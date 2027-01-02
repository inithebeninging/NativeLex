/** Stage 13: the dedicated article viewer -- highlights every target vocabulary mention,
 * underlines the ones the learner doesn't know yet, lets a tap save a word in its REAL reading
 * context (one-tap into My Lexicon, reusing Stage12's real registerExpression -- not a mockup),
 * and ends with a macro-comprehension quiz. Articles themselves are Stage14's real, validated,
 * editorially-authored content; this file only renders them and wires taps to real engines.
 */
import type { ReadinessState } from '../../../../stage12/src/types.js';
import * as lex from '../../../../stage12/src/myLexicon.js';
import { app } from '../../appState.js';
import { buildMatchingPolicy, loadLexiconPolicy } from '../../engine/lexiconPolicyLoader.js';
import { currentArticleId } from '../router.js';
import { escapeHtml, toast } from '../dom.js';
import { icon } from '../icons.js';
import { render } from '../renderLoop.js';
import { computeHighlights, sentenceAroundMention } from '../../../../stage14/src/articles/vocabHighlight.js';
import { isArticleUnlocked } from '../../../../stage14/src/articles/articleUnlock.js';
import { estimatedReadingMinutes, wordCount } from '../../../../stage14/src/articles/articleMetrics.js';
import type { Article } from '../../../../stage14/src/articles/types.js';

/** Unlocked by finishing a wave of its chapter, or open because its chapter's lessons are (level
 * test / a chapter the path has moved past). */
const articleOpen = (a: Article): boolean => isArticleUnlocked(a, app.waves) || app.isChapterArticleOpen(a.unlockChapterIndex);

/** "제목·출처·단어 수·예상 시간을 표시하라": one line of real metadata shown wherever an article
 * is presented, list or detail -- source is labeled honestly (a found excerpt vs a newly written
 * piece), word count/reading time are derived live from the real text (see articleMetrics.ts),
 * never a separately-stored number that could drift. */
function articleMetaLine(article: Article): string {
  const sourceLabel = article.source === 'corpus_excerpt' ? `실제 원문 발췌 (${escapeHtml(article.attribution?.title ?? '')})` : '편집 작성';
  return `${sourceLabel} · ${wordCount(article)} words · ~${estimatedReadingMinutes(article)} min read`;
}

interface QuizState {
  articleId: string;
  answered: Record<string, string>; // questionId -> chosen option id
}

let quizState: QuizState | null = null;

/** "자유 영작은 아티클 하단 선택형 자기평가로 분리하라": the free-sentence production prompt no
 * longer lives in the daily lesson's slot 10 (that is now always a real typed word/chunk/
 * collocation question, see study.ts) -- it lives here instead, as an entirely OPTIONAL,
 * choice-rated activity tied to one of the article's own target words. Never auto-graded (same
 * honest self-assessment discipline Stage11's FREE_PRODUCTION_DISCLAIMER already documents for
 * free text); the learner just rates themselves with 4 discrete buttons. */
interface FreeProductionState {
  articleId: string;
  headwordId: string;
  started: boolean;
  rating: 1 | 2 | 3 | 4 | null;
}

let freeProductionState: FreeProductionState | null = null;

function readinessMap(article: Article): Map<string, ReadinessState> {
  const map = new Map<string, ReadinessState>();
  for (const m of article.mentions) {
    map.set(m.headwordId, app.orch?.stage11.intensive.get(m.headwordId)?.readiness ?? 'unseen');
  }
  return map;
}

function renderHighlightedText(article: Article): string {
  const highlights = computeHighlights(article, readinessMap(article));
  let cursor = 0;
  let html = '';
  for (const m of highlights) {
    html += escapeHtml(article.text.slice(cursor, m.charStart));
    const cls = m.treatment === 'unknown' ? 'mention mention-unknown' : 'mention mention-known';
    html += `<span class="${cls}" data-action="save-mention" data-headword="${escapeHtml(m.headwordId)}" data-start="${m.charStart}" data-end="${m.charEnd}" title="${m.treatment === 'unknown' ? 'Not yet known -- tap to save it from this sentence' : 'Tap to save this context'}">${escapeHtml(article.text.slice(m.charStart, m.charEnd))}</span>`;
    cursor = m.charEnd;
  }
  html += escapeHtml(article.text.slice(cursor));
  return html.split('\n\n').map((para) => `<p>${para}</p>`).join('');
}

function renderQuiz(article: Article): string {
  if (article.comprehensionQuestions.length === 0) return '';
  const answered = quizState?.articleId === article.articleId ? quizState.answered : {};
  const correctCount = article.comprehensionQuestions.filter((q) => {
    const chosen = answered[q.id];
    return chosen && q.options.find((o) => o.id === chosen)?.isCorrect;
  }).length;
  const allAnswered = article.comprehensionQuestions.every((q) => answered[q.id]);
  return `<section class="panel" style="margin-top:20px">
    <div class="section-head"><h2>How well did you follow it?</h2>${allAnswered ? `<span class="pill">${correctCount}/${article.comprehensionQuestions.length}</span>` : ''}</div>
    ${article.comprehensionQuestions.map((q) => {
      const chosen = answered[q.id];
      return `<div class="quiz-question" style="margin-top:16px">
        <p style="font-weight:600">${escapeHtml(q.prompt)}</p>
        <div class="mcq-options">${q.options.map((o) => {
          let cls = 'mcq-option';
          if (chosen) {
            if (o.isCorrect) cls += ' correct';
            else if (o.id === chosen) cls += ' incorrect';
          }
          return `<button class="${cls}" data-action="quiz-answer" data-question="${escapeHtml(q.id)}" data-option="${escapeHtml(o.id)}" ${chosen ? 'disabled' : ''}>${escapeHtml(o.label)}</button>`;
        }).join('')}</div>
        ${chosen ? `<p class="muted" style="margin-top:8px;font-size:13px">${escapeHtml(chosen && q.options.find((o) => o.id === chosen)?.isCorrect ? q.explanation : q.options.find((o) => o.id === chosen)?.whyWrong ?? q.explanation)}</p>` : ''}
      </div>`;
    }).join('')}
  </section>`;
}

/** Picks one real target word from the article's own mentions -- an not-yet-known one first (the
 * word that benefits most from a free-production attempt), else the first mention overall. Null
 * only when the article genuinely has no mentions at all. */
function pickFreeProductionTarget(article: Article): { headwordId: string; spelling: string } | null {
  if (article.mentions.length === 0) return null;
  const readiness = readinessMap(article);
  const unknown = article.mentions.find((m) => {
    const r = readiness.get(m.headwordId) ?? 'unseen';
    return r === 'unseen' || r === 'introduced';
  });
  const target = unknown ?? article.mentions[0]!;
  return { headwordId: target.headwordId, spelling: target.spelling };
}

function renderFreeProduction(article: Article): string {
  const target = pickFreeProductionTarget(article);
  if (!target) return '';
  const state = freeProductionState?.articleId === article.articleId && freeProductionState.headwordId === target.headwordId ? freeProductionState : null;

  let body: string;
  if (!state?.started) {
    body = `<button class="button secondary" data-action="free-production-start" data-headword="${escapeHtml(target.headwordId)}">${icon('mic')}Try a sentence with "${escapeHtml(target.spelling)}"</button>`;
  } else if (state.rating === null) {
    body = `<p style="margin-top:4px">Say or write one sentence of your own using "<strong>${escapeHtml(target.spelling)}</strong>" -- out loud or in your head. Then rate yourself honestly; this is never auto-graded.</p>
      <div class="ratings ratings-4" style="margin-top:14px">
        <button class="rating again" data-action="free-production-rate" data-headword="${escapeHtml(target.headwordId)}" data-rating="1">Couldn't<small>1</small></button>
        <button class="rating" data-action="free-production-rate" data-headword="${escapeHtml(target.headwordId)}" data-rating="2">Struggled<small>2</small></button>
        <button class="rating" data-action="free-production-rate" data-headword="${escapeHtml(target.headwordId)}" data-rating="3">Okay<small>3</small></button>
        <button class="rating known" data-action="free-production-rate" data-headword="${escapeHtml(target.headwordId)}" data-rating="4">Nailed it<small>4</small></button>
      </div>`;
  } else {
    body = `<p class="muted">${icon('check')}Recorded. You can try another word from this article any time.</p>
      <button class="button secondary small" data-action="free-production-reset">Pick another word</button>`;
  }

  return `<section class="panel" style="margin-top:20px">
    <div class="section-head"><h2>Free writing (optional)</h2></div>
    <p class="muted" style="font-size:13px">Not auto-graded, not required -- a quick optional self-check using a word from this article.</p>
    ${body}
  </section>`;
}

export function renderArticle(main: HTMLElement): void {
  const id = currentArticleId();

  if (!id) {
    const unlocked = [...app.articles.values()].filter(articleOpen);
    main.innerHTML = `<div class="study-wrap">
      <span class="eyebrow muted">YOUR READING</span>
      <h1 style="margin-top:10px">Unlocked articles</h1>
      ${unlocked.length === 0
        ? `<div class="panel"><p class="muted">Finish a wave's 10 lessons to unlock its first article. Nothing is unlocked yet -- keep going in Study.</p><a class="button" href="#study">${icon('layers')}Go to Study</a></div>`
        : unlocked.map((a) => `<div class="panel"><div class="section-head"><h2>${escapeHtml(a.title)}</h2></div><p class="muted">Chapter ${a.unlockChapterIndex + 1} · ${articleMetaLine(a)}</p><a class="button lime" href="#article/${encodeURIComponent(a.articleId)}">${icon('book')}Read</a></div>`).join('')}
    </div>`;
    return;
  }

  const article = app.articles.get(id);
  if (!article || !articleOpen(article)) {
    main.innerHTML = `<div class="study-wrap"><h1>Not available yet</h1><p class="muted">This article isn't unlocked for you yet.</p><a class="button" href="#article">${icon('book')}Back to articles</a></div>`;
    return;
  }

  main.innerHTML = `<div class="study-wrap">
    <div class="study-meta"><a href="#article" class="text-button">${icon('book')}All articles</a></div>
    <h1 style="margin-top:10px">${escapeHtml(article.title)}</h1>
    <p class="muted" style="font-size:13px">${articleMetaLine(article)}</p>
    <p class="muted" style="font-size:13px">Highlighted words are from your vocabulary. <strong>Underlined</strong> ones you haven't learned yet -- tap any of them to save it with this exact sentence as context.</p>
    <section class="study-card" style="line-height:1.7">${renderHighlightedText(article)}</section>
    <div class="actions" style="margin-top:16px"><a class="button secondary" href="#study">${icon('repeat')}Review these words</a></div>
    ${renderQuiz(article)}
    ${renderFreeProduction(article)}
  </div>`;
}

async function saveMention(headwordId: string, article: Article, start: number, end: number): Promise<void> {
  const spelling = article.text.slice(start, end);
  const contextText = sentenceAroundMention(article, { headwordId, spelling, charStart: start, charEnd: end });
  const pool = app.contentStore.getWordSummaries([headwordId]);
  const policy = await buildMatchingPolicy();
  const rawPolicy = await loadLexiconPolicy();
  const result = lex.registerExpression(
    app.lexiconEntries,
    { expression: spelling, status: 'new_to_me', type: 'word', meaning: null, personalNote: null, source: article.title, contextText },
    pool,
    policy,
    rawPolicy.maxOriginalContextsStored,
    new Date().toISOString(),
    () => crypto.randomUUID()
  );
  app.lexiconEntries = result.entries;
  // "원탭 문맥 저장 및 복습 대기열 등록": My Lexicon alone doesn't put the word into the FSRS review
  // rotation -- ensureCard registers it (immediately due, see fsrsAdapter.ts) WITHOUT fabricating
  // a graded review event, since the learner only read this word, they haven't been tested on it.
  // Undisambiguated here (no senseId exists on a plain article mention) -> the same '_word_level'
  // bucket every other candidate-sense event uses.
  app.orch.stage11.fsrs.ensureCard(headwordId, 'candidate');
  await app.persist();
  toast(result.isNew ? 'Saved to My Lexicon with this context.' : 'Added this context to your existing entry.');
}

export async function onArticleAction(action: string, target: HTMLElement): Promise<void> {
  if (action === 'save-mention') {
    const id = currentArticleId();
    const article = id ? app.articles.get(id) : null;
    if (!article) return;
    const headwordId = target.dataset.headword ?? '';
    const start = Number(target.dataset.start);
    const end = Number(target.dataset.end);
    await saveMention(headwordId, article, start, end);
  } else if (action === 'quiz-answer') {
    const id = currentArticleId();
    if (!id) return;
    if (!quizState || quizState.articleId !== id) quizState = { articleId: id, answered: {} };
    const questionId = target.dataset.question ?? '';
    quizState.answered[questionId] = target.dataset.option ?? '';
    render();
  } else if (action === 'free-production-start') {
    const id = currentArticleId();
    const headwordId = target.dataset.headword;
    if (!id || !headwordId) return;
    freeProductionState = { articleId: id, headwordId, started: true, rating: null };
    render();
  } else if (action === 'free-production-rate') {
    const id = currentArticleId();
    const headwordId = target.dataset.headword;
    const rating = Number(target.dataset.rating) as 1 | 2 | 3 | 4;
    if (!id || !headwordId || !rating) return;
    freeProductionState = { articleId: id, headwordId, started: true, rating };
    // "자유 영작은... 선택형 자기평가로 분리하라": still real graduation-signal evidence (direct
    // retrieval) when the learner rates themselves 3+ ("Okay"/"Nailed it") -- same honest
    // self-assessment discipline the old daily-lesson prompt used, just relocated here.
    app.recordGraduation(headwordId, null, 'conditional_production', rating >= 3);
    await app.persist();
    render();
  } else if (action === 'free-production-reset') {
    freeProductionState = null;
    render();
  }
}

export function resetArticleQuizState(): void {
  quizState = null;
}
