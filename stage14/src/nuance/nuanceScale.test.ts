import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { EnrichedSense, WordEnrichment } from '../types.js';
import { loadAllEnrichment } from '../enrichmentLoader.js';
import { applyNuanceScales, comparisonRows, intensityGauge, validateNuanceScales, type NuanceScaleFile } from './nuanceScale.js';

const FILE: NuanceScaleFile = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'nuance', 'nuance_scales.json'), 'utf-8'));

const sense = (senseId: string, extra: Partial<EnrichedSense> = {}): EnrichedSense => ({ senseId, coreGlossShort: senseId, ...extra }) as EnrichedSense;
const word = (h: string, senses: EnrichedSense[]): WordEnrichment => ({ headwordId: h, spelling: h, coreSenses: senses }) as WordEnrichment;

describe('nuance scales', () => {
  it('the shipped file is valid and every sense entry points at a real sense', () => {
    expect(validateNuanceScales(FILE)).toEqual([]);
    const real = new Set(Array.from(loadAllEnrichment().values()).flatMap((w) => w.coreSenses.map((s) => s.senseId)));
    for (const id of Object.keys(FILE.senses)) expect(real.has(id), id).toBe(true);
    expect(FILE.groups.embarrassment?.members).toMatchObject({ embarrass: 2, shame: 3 });
  });

  it('applies the overlay only to listed senses; other words stay the same object', () => {
    const file: NuanceScaleFile = {
      version: 1,
      groups: { g: { label: 'G', members: { mild: 2, strong: 4 } } },
      senses: { s1: { nuanceGroup: 'g', intensity: 4, nuanceTone: 'formal', compareWith: ['mild'] }, bad: { nuanceGroup: 'g', intensity: 9 } },
    };
    const plain = word('plain', [sense('p')]);
    const out = applyNuanceScales(new Map([['strong', word('strong', [sense('s1'), sense('s2')])], ['plain', plain], ['b', word('b', [sense('bad')])]]), file);
    expect(out.get('plain')).toBe(plain);
    expect(out.get('strong')!.coreSenses[0]).toMatchObject({ nuanceGroup: 'g', intensity: 4, nuanceTone: 'formal', compareWith: ['mild'] });
    expect(out.get('strong')!.coreSenses[1]!.intensity).toBeUndefined();
    expect(out.get('b')!.coreSenses[0]!.intensity).toBeUndefined(); // invalid intensity ignored
    expect(validateNuanceScales(file)).toEqual(['bad: intensity 9 is not 1-5']);
  });

  it('gauge and comparison rows', () => {
    expect(intensityGauge(4)).toBe('4/5 ■■■■□');
    expect(intensityGauge(1)).toBe('1/5 ■□□□□');
    const s = sense('x', { nuanceGroup: 'unwillingness', intensity: 3, compareWith: ['unwilling', 'hesitant', 'nope'] });
    expect(comparisonRows(s, 'reluctant', FILE.groups)).toEqual([
      { word: 'hesitant', intensity: 2, current: false },
      { word: 'reluctant', intensity: 3, current: true },
      { word: 'unwilling', intensity: 4, current: false },
    ]);
    expect(comparisonRows(sense('y'), 'y', FILE.groups)).toEqual([]);
    expect(comparisonRows(sense('z', { nuanceGroup: 'insult', intensity: 3 }), 'idiot', FILE.groups)).toEqual([]);
  });
});
