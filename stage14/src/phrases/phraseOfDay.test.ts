import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { phraseOfDay, type DailyPhraseSet } from './phraseOfDay.js';

const set: DailyPhraseSet = JSON.parse(readFileSync(new URL('../../data/phrases/phrases_daily.json', import.meta.url), 'utf-8'));
const REGISTERS = new Set(['neutral', 'formal', 'informal', 'official', 'academic', 'literature']);

describe('phrases_daily.json', () => {
  it('every phrase has an expression, one of the 6 register tags and a one-line example', () => {
    expect(set.phrases.length).toBeGreaterThan(500);
    for (const p of set.phrases) {
      expect(p.expression.length).toBeGreaterThan(0);
      expect(REGISTERS.has(p.register)).toBe(true);
      expect(p.example.length).toBeGreaterThan(0);
      expect(p.example).not.toContain('\n');
      expect(p.exampleSource.length).toBeGreaterThan(0);
      // Every phrase has a definition: Wiktionary, else editorial (one line, 12 words or fewer).
      expect(p.definition?.trim().length ?? 0).toBeGreaterThan(2);
      expect(p.definitionSource).toBeTruthy();
      if (p.definitionSource === 'editorial') expect(p.definition!.split(/\s+/).length).toBeLessThanOrEqual(12);
    }
  });

  it('holds no duplicate ids or phrases (PHRASE lists some phrases once per meaning, e.g. "used to" past / accustomed)', () => {
    expect(new Set(set.phrases.map((p) => p.id)).size).toBe(set.phrases.length);
    expect(new Set(set.phrases.map((p) => `${p.expression.toLowerCase()}|${p.meaningNote}`)).size).toBe(set.phrases.length);
  });
});

describe('phraseOfDay', () => {
  it('is the same all day and moves to the next phrase the next day', () => {
    const a = phraseOfDay(set, '2026-12-26')!;
    expect(phraseOfDay(set, '2026-12-26')!.id).toBe(a.id);
    const i = set.phrases.indexOf(a);
    expect(phraseOfDay(set, '2026-12-27')!.id).toBe(set.phrases[(i + 1) % set.phrases.length]!.id);
  });

  it('returns null for an empty set or a malformed date', () => {
    expect(phraseOfDay({ schemaVersion: 'x', phrases: [] }, '2026-12-26')).toBeNull();
    expect(phraseOfDay(set, 'yesterday')).toBeNull();
    expect(phraseOfDay(null, '2026-12-26')).toBeNull();
  });
});
