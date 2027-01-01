import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { phraseKind, phrasePos } from './phraseKind.js';
import { blankExample, buildPhraseQuiz } from './phraseQuiz.js';
import type { DailyPhrase } from './phraseOfDay.js';

const wk = (expr: string, pos: string) => `Wiktionary: "${expr}" (${pos}), CC BY-SA 4.0`;
function ph(over: Partial<DailyPhrase>): DailyPhrase {
  return { id: over.expression ?? 'x', expression: 'x', meaningNote: null, register: 'neutral', definition: 'def', definitionSource: 'editorial', example: 'ex', exampleSource: 'src', list: 'PHRASE', listRank: 1, ...over };
}

describe('phraseKind', () => {
  it('uses only real data fields', () => {
    expect(phrasePos({ definitionSource: wk('deal with', 'verb') })).toBe('verb');
    expect(phraseKind(ph({ expression: 'deal with', definitionSource: wk('deal with', 'verb') }))).toBe('phrasal');
    expect(phraseKind(ph({ expression: 'no idea', register: 'informal', definitionSource: wk('no idea', 'phrase') }))).toBe('idiom');
    expect(phraseKind(ph({ expression: 'bring', definitionSource: wk('bring', 'verb') }))).toBe('neutral');
    expect(phraseKind(ph({ register: 'informal' }))).toBe('informal');
    expect(phraseKind(ph({ register: 'academic' }))).toBe('academic');
    expect(phraseKind(ph({ register: 'formal', tone: 'negative' }))).toBe('negative');
  });

  it('classifies the real phrase set without gaps', () => {
    const set = JSON.parse(readFileSync(new URL('../../data/phrases/phrases_daily.json', import.meta.url), 'utf-8')) as { phrases: DailyPhrase[] };
    const kinds = new Set(set.phrases.map(phraseKind));
    expect(kinds.has('phrasal')).toBe(true);
    expect(kinds.has('idiom')).toBe(true);
  });
});

describe('phrase quiz', () => {
  it('blanks the phrase in its example, else null', () => {
    expect(blankExample({ expression: 'deal with', example: 'Issues to Deal  with today.' })).toBe('Issues to ____ today.');
    expect(blankExample({ expression: 'happen to (be)', example: 'I happen to be here.' })).toBeNull();
    expect(blankExample({ expression: 'ever since', example: 'Nothing here.' })).toBeNull();
  });

  it('builds a reproducible round with the answer among 4 distinct options', () => {
    const all = ['take up', 'set off', 'move on', 'deal with', 'no idea', 'oh well'].map((e) => ph({ expression: e, example: `We ${e} now.` }));
    const seeded = () => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
    const a = buildPhraseQuiz(all.slice(0, 3), all, seeded());
    expect(a).toEqual(buildPhraseQuiz(all.slice(0, 3), all, seeded()));
    expect(a).toHaveLength(3);
    for (const q of a) {
      expect(new Set(q.options).size).toBe(4);
      expect(q.options).toContain(q.answer);
      if (q.type === 'blank') expect(q.prompt).toContain('____');
    }
    expect(buildPhraseQuiz(all, all.slice(0, 3), Math.random)).toEqual([]);
  });
});
