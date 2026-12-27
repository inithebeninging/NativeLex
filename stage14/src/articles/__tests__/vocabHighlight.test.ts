import { describe, expect, it } from 'vitest';
import type { ReadinessState } from '../../../../stage12/src/types.js';
import { computeHighlights, sentenceAroundMention } from '../vocabHighlight.js';
import type { Article } from '../types.js';

function fakeArticle(): Article {
  const text = 'She made the arrest at dawn. The old building stood quiet. Nobody spoke of it again.';
  const arrestStart = text.indexOf('arrest');
  const buildingStart = text.indexOf('building');
  return {
    articleId: 'a1',
    title: 'Fixture',
    unlockChapterIndex: 0,
    text,
    mentions: [
      { headwordId: 'h-arrest', spelling: 'arrest', charStart: arrestStart, charEnd: arrestStart + 6 },
      { headwordId: 'h-building', spelling: 'building', charStart: buildingStart, charEnd: buildingStart + 8 },
    ],
    comprehensionQuestions: [],
    authoredAtUtc: '2026-01-01T00:00:00.000Z',
    source: 'editorial_authored',
    lengthCategory: 'general',
  };
}

describe('computeHighlights', () => {
  it('treats a word the learner has never seen as unknown by default', () => {
    const result = computeHighlights(fakeArticle(), new Map());
    expect(result.every((m) => m.treatment === 'unknown')).toBe(true);
  });

  it('treats a word at/above the known bar as known, and below it as unknown', () => {
    const readiness = new Map<string, ReadinessState>([
      ['h-arrest', 'review_ready'], // well above the default bar
      ['h-building', 'introduced'], // below the default bar (recall_ready)
    ]);
    const result = computeHighlights(fakeArticle(), readiness);
    expect(result.find((m) => m.headwordId === 'h-arrest')!.treatment).toBe('known');
    expect(result.find((m) => m.headwordId === 'h-building')!.treatment).toBe('unknown');
  });

  it('returns mentions sorted by position in the text regardless of input order', () => {
    const article = fakeArticle();
    article.mentions = [...article.mentions].reverse();
    const result = computeHighlights(article, new Map());
    expect(result[0]!.headwordId).toBe('h-arrest');
    expect(result[1]!.headwordId).toBe('h-building');
  });
});

describe('sentenceAroundMention', () => {
  it('extracts just the sentence containing the mention, not the whole article', () => {
    const article = fakeArticle();
    const buildingMention = article.mentions[1]!;
    const sentence = sentenceAroundMention(article, buildingMention);
    expect(sentence).toBe('The old building stood quiet.');
  });

  it('works for a mention in the first sentence', () => {
    const article = fakeArticle();
    const arrestMention = article.mentions[0]!;
    expect(sentenceAroundMention(article, arrestMention)).toBe('She made the arrest at dawn.');
  });
});
