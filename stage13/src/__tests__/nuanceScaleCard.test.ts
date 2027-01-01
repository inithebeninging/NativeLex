import { describe, expect, it } from 'vitest';
import type { EnrichedSense } from '../../../stage14/src/types.js';
import { renderNuanceScale, toneBarClass } from '../ui/nuanceScale.js';
import { applyNuanceScales } from '../../../stage14/src/nuance/nuanceScale.js';
import { NUANCE_SCALES } from '../engine/nuanceScales.js';

const sense = (extra: Partial<EnrichedSense> = {}): EnrichedSense => ({ senseId: 's', coreGlossShort: 'x', ...extra }) as EnrichedSense;

describe('nuance scale on word cards', () => {
  it('a word without nuance data renders exactly as before (nothing added)', () => {
    expect(renderNuanceScale(sense(), 'plain')).toBe('');
    expect(toneBarClass(sense())).toBe('');
  });

  it('shows tone badge, colour bar class, 4/5 gauge and the group comparison', () => {
    const s = sense({ nuanceGroup: 'unwillingness', intensity: 4, nuanceTone: 'formal', compareWith: ['reluctant', 'unwilling'] });
    const html = renderNuanceScale(s, 'loath');
    expect(toneBarClass(s)).toBe(' tone-bar tone-tint tone-formal');
    expect(html).toContain('tone-badge tone-formal');
    expect(html).toContain('4/5 ■■■■□');
    expect(html).toMatch(/reluctant[\s\S]*loath/); // mildest first
    expect(html).toContain('cmp-row current');
  });

  it('the bundled overlay reaches real senses (shame/embarrass group kept as reference data)', () => {
    const id = Object.keys(NUANCE_SCALES.senses)[0]!;
    const out = applyNuanceScales(new Map([['h', { headwordId: 'h', spelling: 'h', coreSenses: [sense({ senseId: id })] } as never]]), NUANCE_SCALES);
    expect(out.get('h')!.coreSenses[0]!.intensity).toBeGreaterThan(0);
    expect(Object.keys(NUANCE_SCALES.groups)).toContain('embarrassment');
  });

  it('a real sense without the overlay still gets a colour from its connotation / register', () => {
    const s = sense({ connotation: 'Negative: suggests something bad', register: ['formal'] } as Partial<EnrichedSense>);
    expect(toneBarClass(s)).toBe(' tone-bar tone-tint tone-negative');
    expect(renderNuanceScale(s, 'grim')).toContain('tone-badge tone-negative');
  });
});
