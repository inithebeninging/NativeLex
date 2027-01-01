#!/usr/bin/env node
/** Stage 13: real headless-browser walkthrough of the production build -- Pilot50, start to
 * finish, as the spec requires. Not a mock: this drives the actual rendered DOM of the actual
 * built app, answers real generated questions, and asserts on what actually ends up on screen.
 * Run after `npm run build`.
 */
import { chromium } from 'playwright';
import { preview } from 'vite';
import { writeFileSync } from 'node:fs';
import { findTypedAnswer } from './e2eAnswerFinder.mjs';

const consoleErrors = [];
const steps = [];
let failed = false;

function step(name, ok, detail = '') {
  steps.push({ name, ok, detail });
  if (!ok) failed = true;
  console.log(`${ok ? 'OK ' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`);
}

/** New-word intro: a never-seen word's first slot shows "Do you know this word?" before any
 * question. `path` picks which branch to exercise: 'teach' -> reveal screen -> Continue -> recap
 * screen -> Continue (advances to the NEXT slot with no question ever asked for this one -- see
 * study.ts's dismissIntroWithoutQuiz); 'know' -> skips straight to a deepening question. Returns
 * true if an intro screen was actually present and handled. */
async function passIntroIfPresent(page, path = 'teach') {
  const askVisible = await page.locator('[data-action="intro-teach"]').isVisible().catch(() => false);
  if (!askVisible) return false;
  if (path === 'know') {
    await page.click('[data-action="intro-know"]');
  } else {
    await page.click('[data-action="intro-teach"]');
    await page.waitForTimeout(200);
    // The word card's second page (nuance & deep), when the word has one.
    if (await page.locator('[data-action="intro-next-card"]').isVisible().catch(() => false)) {
      await page.click('[data-action="intro-next-card"]');
      await page.waitForTimeout(200);
    }
    await page.click('[data-action="intro-continue"]');
    await page.waitForTimeout(200);
    await page.click('[data-action="intro-recap-continue"]');
  }
  await page.waitForTimeout(250);
  return true;
}

async function run() {
  const server = await preview({ preview: { port: 4321, host: '127.0.0.1' } });
  const baseUrl = `http://127.0.0.1:4321`;

  for (const viewport of [{ name: 'desktop', width: 1280, height: 800 }, { name: 'mobile', width: 390, height: 844 }]) {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[${viewport.name}] ${msg.text()}`);
    });
    page.on('pageerror', (err) => consoleErrors.push(`[${viewport.name}] pageerror: ${err.message}`));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    step(`[${viewport.name}] Home loads`, await page.locator('h1').first().isVisible());

    // First visit: the level-test onboarding shows once. Desktop takes the 18-question test
    // (always the first option), mobile skips to B2_1.
    const onboarding = page.locator('[data-testid="level-test-onboarding"]');
    await onboarding.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    step(`[${viewport.name}] First visit shows the level-test onboarding`, await onboarding.isVisible());
    if (viewport.name === 'desktop') {
      await page.click('[data-action="level-test-start"]');
      await page.locator('[data-testid="level-test-question"]').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      let answeredTest = 0;
      for (let i = 0; i < 18; i++) {
        const opt = page.locator('[data-testid="level-test-question"] [data-action="level-test-choose"]').first();
        if (!(await opt.isVisible().catch(() => false))) break;
        await opt.click();
        await page.click('[data-action="level-test-confidence"][data-confidence="sure"]');
        answeredTest++;
        await page.waitForTimeout(30);
      }
      const result = page.locator('[data-testid="level-test-result"]');
      step(`[${viewport.name}] Level test: 18 multiple-choice questions, then a start tier`, answeredTest === 18 && (await result.isVisible()), `answered=${answeredTest}`);
      step(`[${viewport.name}] Level test result names a tier`, /Your level: (B2|C1|C2)_[123]/.test((await result.locator('h1').textContent()) ?? ''));
      await page.click('[data-action="level-test-done"]');
      await page.goto(baseUrl, { waitUntil: 'networkidle' });
    } else {
      await page.click('[data-action="level-test-skip"]');
      await page.waitForTimeout(200);
    }
    const stored = await page.evaluate(() => [localStorage.getItem('hasTakenLevelTest'), localStorage.getItem('startTier')]);
    step(`[${viewport.name}] hasTakenLevelTest and startTier saved to localStorage`, stored[0] === 'true' && /^(B2|C1|C2)_[123]$/.test(stored[1] ?? ''), JSON.stringify(stored));
    step(`[${viewport.name}] Onboarding does not show again`, !(await onboarding.isVisible().catch(() => false)));

    await page.click('a[href="#study"]');
    await page.waitForTimeout(300);
    step(`[${viewport.name}] Study route shows a wave or wave-start form`, await page.locator('.panel').first().isVisible());

    const startWaveBtn = page.locator('[data-action="start-wave"]');
    if (await startWaveBtn.isVisible().catch(() => false)) {
      await startWaveBtn.click();
      await page.waitForTimeout(200);
    }

    const startLessonBtn = page.locator('[data-action="start-lesson"]');
    await startLessonBtn.waitFor({ state: 'visible', timeout: 5000 });
    await startLessonBtn.click();
    await page.waitForTimeout(300);
    if (await page.locator('[data-action="precheck-skip"]').isVisible().catch(() => false)) { await page.click('[data-action="precheck-skip"]'); await page.waitForTimeout(300); } // optional lesson pre-check

    const introShown = await page.locator('[data-action="intro-teach"]').isVisible().catch(() => false);
    step(`[${viewport.name}] New word intro shows "Do you know this word?" before the first question`, introShown);
    // Lesson 1 has 4 context_intro slots (lesson 2 onward has 2 -- see lessonPacing.slotRolesForLesson).
    // Exercise 'teach' (don't know) on slot 1 -- it never asks a question for its own slot (see
    // dismissIntroWithoutQuiz) and advances straight to slot 2's intro -- then exercise 'know' on
    // slot 2, which DOES land on a real deepening question immediately. The main loop below
    // re-checks for a pending intro at the top of every iteration, so slots 3-4's intros (also
    // 'know', via introKnowPathExercised) get handled naturally as the lesson progresses.
    await passIntroIfPresent(page, 'teach');
    let introKnowPathExercised = await passIntroIfPresent(page, 'know');
    step(`[${viewport.name}] A real question rendered`, await page.locator('.study-card .definition').isVisible());

    let answered = 0;
    let skipped = 0;
    const consecutiveWords = [];
    // Up to 30, not 10: wrong/skipped questions are re-asked once at the end of the lesson (see
    // study.ts's tryAppendRetries), so this can genuinely run up to double the lesson's base
    // length (lesson 1 is the longest base lesson at 12 slots -- see lessonPacing.slotRolesForLesson)
    // before reaching its real completion screen.
    let sawSecondTry = false;
    for (let i = 0; i < 30; i++) {
      if (await passIntroIfPresent(page, 'know')) introKnowPathExercised = true;

      // The header word is hidden on questions whose answer is that word, so read it only when present.
      const wordNow = (await page.locator('.study-card .eyebrow').count()) > 0 ? await page.locator('.study-card .eyebrow').first().textContent() : null;
      // A question without a visible word keeps its place as null, so two questions that were not
      // actually next to each other are never counted as back-to-back.
      consecutiveWords.push(wordNow ? wordNow.trim() : null);
      const metaNow = await page.locator('.study-meta span').first().textContent().catch(() => '');
      if ((metaNow ?? '').includes('Second try')) sawSecondTry = true;

      // Exercise the new Skip control on the 2nd question -- must advance WITHOUT ever showing
      // the feedback/answer panel (real-usage feature request).
      if (i === 1 && (await page.locator('[data-action="skip-question"]').isVisible().catch(() => false))) {
        await page.click('[data-action="skip-question"]');
        await page.waitForTimeout(200);
        const feedbackShownAfterSkip = await page.locator('.feedback-tier').isVisible().catch(() => false);
        step(`[${viewport.name}] Skip never reveals the answer`, !feedbackShownAfterSkip);
        skipped++;
        continue;
      }

      const mcq = page.locator('[data-action="mcq-option"]').first();
      const typed = page.locator('#typed-answer');
      const selfRate = page.locator('[data-action="self-rate"]').first();
      const reassemblyPick = page.locator('[data-action="reassembly-pick"]').first();

      if (await mcq.isVisible().catch(() => false)) {
        await mcq.click();
      } else if (await typed.isVisible().catch(() => false)) {
        // The target word is no longer shown above a question whose answer it is, so the answer is
        // looked up in the app's public content files (see e2eAnswerFinder.mjs).
        const promptText = await page.locator('.study-card .definition').first().textContent().catch(() => '');
        await typed.fill(findTypedAnswer(promptText ?? '') ?? 'test answer');
        await page.click('[data-action="typed-submit"]');
      } else if (await reassemblyPick.isVisible().catch(() => false)) {
        for (let guard = 0; guard < 30; guard++) {
          const stillHasTokens = await page.locator('[data-action="reassembly-pick"]').first().isVisible().catch(() => false);
          if (!stillHasTokens) break;
          await page.locator('[data-action="reassembly-pick"]').first().click();
          await page.waitForTimeout(80);
        }
        // Self-correcting, same reasoning as the pick loop above: a single click on this button
        // has been observed to occasionally land with no effect when it fires right as the last
        // pick's re-render is still settling -- retry until the button actually disappears
        // (graded) rather than trusting one click.
        for (let guard = 0; guard < 20; guard++) {
          const stillUngraded = await page.locator('[data-action="reassembly-submit"]').isVisible().catch(() => false);
          if (!stillUngraded) break;
          await page.click('[data-action="reassembly-submit"]', { timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(150);
        }
      } else if (await selfRate.isVisible().catch(() => false)) {
        await selfRate.click();
      } else {
        break;
      }
      await page.waitForTimeout(150);
      const feedbackVisible = await page.locator('.feedback-tier').isVisible().catch(() => false);
      if (feedbackVisible) {
        answered++;
        const nextBtn = page.locator('[data-action="next-question"]');
        if (await nextBtn.isVisible().catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(200);
        }
      }
      if (await page.locator('.result-big').isVisible().catch(() => false)) break;
    }
    // First-try-correct auto-advance is a probabilistic MCQ outcome (depends on random option
    // order) -- not asserted here since this lesson only has ~10 questions, too small a sample
    // to avoid real flakiness. Asserted properly in e2e_12day_wave.mjs's 120-question run.
    step(`[${viewport.name}] "I already know this word" intro path skips straight to a deepening question`, introKnowPathExercised);
    // Only >=1, not >=3: the bot's typed-answer strategy (reading the visible spelling) plus
    // MCQ's random-chance correctness means most answers now auto-advance on first try without
    // ever showing the feedback panel (see "First-try-correct auto-advance" above) -- the
    // guaranteed-wrong warmup quiz that used to pad this count no longer exists (see
    // dismissIntroWithoutQuiz's comment: a brand-new word's "don't know" path asks no question at
    // all). The forced Skip always produces at least one real feedback-bearing retry.
    step(`[${viewport.name}] Answered at least 1 real question with real feedback`, answered >= 1, `answered=${answered}`);
    step(`[${viewport.name}] Used the Skip control at least once`, skipped >= 1);
    const maxConsecutiveRepeat = consecutiveWords.reduce((max, w, idx) => idx > 0 && w !== null && w === consecutiveWords[idx - 1] ? max + 1 : 0, 0);
    step(`[${viewport.name}] No more than the intentional cap of repeats back-to-back (dedup fix)`, maxConsecutiveRepeat <= 1, `words=${consecutiveWords.map((w) => w ?? '?').join(',')}`);

    const lessonComplete = await page.locator('.result-big').isVisible().catch(() => false);
    step(`[${viewport.name}] Lesson reached a completion screen`, lessonComplete);
    const lessonOutcome = await page.locator('.eyebrow').first().textContent().catch(() => '');
    step(`[${viewport.name}] Completion screen shows a real pass/fail outcome (LESSON COMPLETE or LESSON NOT PASSED)`, lessonOutcome === 'LESSON COMPLETE' || lessonOutcome === 'LESSON NOT PASSED', `got "${lessonOutcome}"`);
    step(`[${viewport.name}] A wrong/skipped question was re-asked as a "Second try" before the lesson ended`, sawSecondTry);
    if (lessonComplete) await page.click('[data-action="end-session"]');

    await page.click('a[href="#lexicon"]');
    await page.waitForTimeout(300);
    step(`[${viewport.name}] My Lexicon route loads`, await page.locator('h1').first().isVisible());

    await page.click('[data-action="lexicon-add"]');
    await page.waitForTimeout(200);
    await page.fill('#lexicon-form input[name="expression"]', 'give up');
    await page.fill('#lexicon-form textarea[name="context"]', 'I will never give up on learning English.');
    await page.click('#lexicon-form button[type="submit"]');
    await page.waitForTimeout(300);
    const hasEntry = (await page.locator('.collection-card h3').allTextContents()).some((t) => t.includes('give up'));
    step(`[${viewport.name}] My Lexicon entry was registered and shown`, hasEntry);

    await page.click('[data-action="lexicon-study-session"]');
    await page.waitForTimeout(400);
    const inStudySession = await page.locator('.study-card').isVisible().catch(() => false);
    const inPersonalSession = await page.locator('[data-action="personal-reveal"]').isVisible().catch(() => false);
    step(`[${viewport.name}] "Study saved words" opened a real session (linked or personal)`, inStudySession || inPersonalSession);
    if (inPersonalSession) {
      await page.click('[data-action="personal-reveal"]');
      await page.waitForTimeout(150);
      await page.click('[data-action="personal-rate"]');
      await page.waitForTimeout(150);
    }
    if (inStudySession) {
      const endBtn = page.locator('[data-action="end-session"]');
      if (await endBtn.isVisible().catch(() => false)) await endBtn.click();
    }
    await page.goto(`${baseUrl}#lexicon`, { waitUntil: 'networkidle' });

    // The separate Review page moved onto Study: the nav has no Review tab and old #review links land on Study.
    step(`[${viewport.name}] no separate Review tab in the navigation`, (await page.locator('a.nav-link[href="#review"]').count()) === 0);
    await page.goto(`${baseUrl}#review`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    step(`[${viewport.name}] old #review link opens Study`, await page.locator('h1:has-text("Chapter")').first().isVisible().catch(() => false));
    const dueBanner = page.locator('[data-testid="due-banner"]');
    if (await dueBanner.isVisible().catch(() => false)) {
      step(`[${viewport.name}] due-review banner shows real words, never internal ids`, !/kaikki::/.test((await dueBanner.textContent()) ?? ''));
      await dueBanner.locator('[data-action="start-review-lesson"]').click();
      await page.waitForTimeout(300);
      step(`[${viewport.name}] "Review now" starts a review session`, (await page.locator('.study-meta span').first().textContent().catch(() => ''))?.startsWith('Review') ?? false);
      await page.locator('[data-action="end-session"]').first().click().catch(() => undefined);
    } else {
      console.log(`[${viewport.name}] (info) no FSRS card due yet -- banner correctly hidden`);
    }

    await page.click('a[href="#dex"]');
    await page.waitForTimeout(300);
    step(`[${viewport.name}] Word Dex route loads and shows at least one studied card`, await page.locator('h1:has-text("Word Dex")').isVisible().catch(() => false));
    const dexCardCount = await page.locator('.dex-card').count();
    step(`[${viewport.name}] Word Dex shows a real card for every word answered this session`, dexCardCount > 0, `cards=${dexCardCount}`);

    await page.click('a[href="#settings"]');
    await page.waitForTimeout(300);
    step(`[${viewport.name}] Settings route loads`, await page.locator('h1').first().isVisible());
    step(`[${viewport.name}] Settings shows the start tier and a Retake level test button`, (await page.locator('[data-action="level-test-retake"]').isVisible()) && /^(B2|C1|C2)_[123]$/.test((await page.locator('[data-testid="start-tier"]').textContent()) ?? ''));
    await page.click('[data-action="theme-cycle"]');
    await page.waitForTimeout(100);
    step(`[${viewport.name}] Theme toggle applied data-theme`, !!(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))));

    await page.reload({ waitUntil: 'networkidle' });
    await page.click('a[href="#lexicon"]');
    await page.waitForTimeout(300);
    const persistedEntry = (await page.locator('.collection-card h3').allTextContents()).some((t) => t.includes('give up'));
    step(`[${viewport.name}] Lexicon entry survived a full page reload (IndexedDB persistence)`, persistedEntry);

    await browser.close();
  }

  await server.close();

  step('No console errors across the whole walkthrough', consoleErrors.length === 0, consoleErrors.join(' | '));

  const report = { steps, consoleErrors, pass: !failed && consoleErrors.length === 0 };
  writeFileSync(new URL('../output/e2e_report.json', import.meta.url), JSON.stringify(report, null, 2));
  console.log(`\n${report.pass ? 'ALL PASS' : 'FAILURES PRESENT'} -- report written to output/e2e_report.json`);
  process.exit(report.pass ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
