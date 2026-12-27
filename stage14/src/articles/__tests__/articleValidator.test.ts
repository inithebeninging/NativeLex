import { describe, expect, it } from 'vitest';
import { loadPilot50Bundle } from '../../pilot50Bundle.js';
import { validateArticle } from '../articleValidator.js';
import type { Article } from '../types.js';

function findBySpelling(bundle: ReturnType<typeof loadPilot50Bundle>, spelling: string) {
  const entry = Object.values(bundle.cards).find((c) => c.word.spelling === spelling);
  if (!entry) throw new Error(`fixture setup: '${spelling}' not found in the real bundle`);
  return entry;
}

function validArticle(): Article {
  const bundle = loadPilot50Bundle();
  const arrest = findBySpelling(bundle, 'arrest');
  const text = 'The officer made the arrest outside the old building on Fifth Street. Nobody on the block had expected anything like it, and the neighbors talked about it for weeks afterward.';
  const arrestStart = text.indexOf('arrest');
  const buildingStart = text.indexOf('building');
  return {
    articleId: 'test.article.1',
    title: 'A Quiet Morning',
    unlockChapterIndex: 0,
    text,
    mentions: [
      { headwordId: arrest.word.headword_id, spelling: 'arrest', charStart: arrestStart, charEnd: arrestStart + 'arrest'.length },
      { headwordId: findBySpelling(bundle, 'building').word.headword_id, spelling: 'building', charStart: buildingStart, charEnd: buildingStart + 'building'.length },
    ],
    comprehensionQuestions: [
      {
        id: 'q1',
        prompt: 'Where did the described event take place, based on the passage as a whole?',
        options: [
          { id: 'a', label: 'Outside a building on Fifth Street', isCorrect: true, whyWrong: null },
          { id: 'b', label: 'Inside a police station', isCorrect: false, whyWrong: 'The passage never mentions a police station -- the event is explicitly placed outside a building on Fifth Street.' },
        ],
        explanation: 'The passage states the arrest happened "outside the old building on Fifth Street."',
      },
    ],
    authoredAtUtc: new Date().toISOString(),
    source: 'editorial_authored',
    lengthCategory: 'general',
  };
}

describe('validateArticle against the real Pilot50 bundle', () => {
  it('passes for a well-formed article grounded in real headwords', () => {
    const bundle = loadPilot50Bundle();
    const issues = validateArticle(validArticle(), bundle);
    expect(issues).toEqual([]);
  });

  it('flags text over its declared length cap (일반 450단어·특별 장문 800단어)', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.text = `${article.text} filler`.repeat(60); // well over 450 words
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('over the general cap of 450'))).toBe(true);
  });

  it('allows up to 800 words when explicitly tagged special_long_form', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.lengthCategory = 'special_long_form';
    article.text = `${article.text} filler`.repeat(20); // over 450, under 800
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('cap'))).toBe(false);
  });

  it('flags a mention whose span has drifted out of sync with the text', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.mentions[0]!.charEnd += 2; // now points past the real word
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('stale span'))).toBe(true);
  });

  it('flags a mention headwordId not present in the real bundle', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.mentions[0]!.headwordId = 'not-a-real-headword-id';
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('not found in the real Pilot50 bundle'))).toBe(true);
  });

  it('flags a mention spelling that is neither the headword nor a known inflection', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.mentions[0]!.spelling = 'arresting-ish'; // not a real inflection
    // keep the span consistent with the (wrong) spelling so only the inflection check fires
    article.text = article.text.slice(0, article.mentions[0]!.charStart) + 'arresting-ish' + article.text.slice(article.mentions[0]!.charEnd);
    article.mentions[0]!.charEnd = article.mentions[0]!.charStart + 'arresting-ish'.length;
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('not the headword'))).toBe(true);
  });

  it('requires exactly one correct comprehension option, never zero and never multiple', () => {
    const bundle = loadPilot50Bundle();
    const twoCorrect = validArticle();
    twoCorrect.comprehensionQuestions[0]!.options[1]!.isCorrect = true;
    expect(validateArticle(twoCorrect, bundle).some((i) => i.issue.includes('exactly one is required'))).toBe(true);

    const zeroCorrect = validArticle();
    zeroCorrect.comprehensionQuestions[0]!.options[0]!.isCorrect = false;
    expect(validateArticle(zeroCorrect, bundle).some((i) => i.issue.includes('exactly one is required'))).toBe(true);
  });

  it('requires every wrong comprehension option to carry a specific whyWrong, not just text-match silence', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.comprehensionQuestions[0]!.options[1]!.whyWrong = null;
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('whyWrong'))).toBe(true);
  });

  it('rejects an article with no comprehension questions at all', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.comprehensionQuestions = [];
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('macro-understanding quiz is required'))).toBe(true);
  });

  it('rejects a too-short passage', () => {
    const bundle = loadPilot50Bundle();
    const article = validArticle();
    article.text = 'Too short.';
    article.mentions = [];
    const issues = validateArticle(article, bundle);
    expect(issues.some((i) => i.issue.includes('too short to be a real reading passage'))).toBe(true);
  });
});
