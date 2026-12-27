import { describe, expect, it } from 'vitest';
import { LENGTH_CAPS, estimatedReadingMinutes, exceedsLengthCap, wordCount } from '../articleMetrics.js';
import type { Article } from '../types.js';

function fakeArticle(text: string, lengthCategory: Article['lengthCategory'] = 'general'): Article {
  return {
    articleId: 'a',
    title: 't',
    unlockChapterIndex: 0,
    text,
    mentions: [],
    comprehensionQuestions: [],
    authoredAtUtc: new Date().toISOString(),
    source: 'editorial_authored',
    lengthCategory,
  };
}

describe('articleMetrics', () => {
  it('counts words by whitespace splitting', () => {
    expect(wordCount(fakeArticle('one two three'))).toBe(3);
    expect(wordCount(fakeArticle(''))).toBe(0);
  });

  it('estimates reading time at ~200 words/minute, minimum 1 minute', () => {
    expect(estimatedReadingMinutes(fakeArticle('word '.repeat(10)))).toBe(1);
    expect(estimatedReadingMinutes(fakeArticle('word '.repeat(400)))).toBe(2);
  });

  it('LENGTH_CAPS matches the product spec (일반 450단어 · 특별 장문 800단어)', () => {
    expect(LENGTH_CAPS.general).toBe(450);
    expect(LENGTH_CAPS.special_long_form).toBe(800);
  });

  it('exceedsLengthCap respects the article\'s own declared category', () => {
    const text = 'word '.repeat(600);
    expect(exceedsLengthCap(fakeArticle(text, 'general'))).toBe(true);
    expect(exceedsLengthCap(fakeArticle(text, 'special_long_form'))).toBe(false);
  });
});
