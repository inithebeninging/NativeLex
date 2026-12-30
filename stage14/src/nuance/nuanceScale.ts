/** Stage 14: synonym intensity ("어감 세기") and nuance-type data for word cards.
 *
 * data/nuance/nuance_scales.json holds intensity groups (spelling -> 1..5) and, per senseId, the
 * sense's group, intensity, colour-coded nuance type and the words to compare it with. It is an
 * overlay: applyNuanceScales copies the fields onto matching senses and leaves everything else
 * as it is, so words without entries keep their exact old data and UI. Display only -- the
 * scheduler, question generators and level test never read these fields.
 */
import { NUANCE_TONES, type EnrichedSense, type NuanceIntensity, type NuanceTone, type WordEnrichment } from '../types.js';

export interface NuanceGroup {
  label: string;
  members: Record<string, number>;
}

export interface NuanceSenseEntry {
  nuanceGroup: string;
  intensity: number;
  nuanceTone?: string;
  compareWith?: string[];
}

export interface NuanceScaleFile {
  version: number;
  groups: Record<string, NuanceGroup>;
  senses: Record<string, NuanceSenseEntry>;
}

export const MAX_INTENSITY = 5;

export function isIntensity(x: unknown): x is NuanceIntensity {
  return typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= MAX_INTENSITY;
}

export function isNuanceTone(x: unknown): x is NuanceTone {
  return typeof x === 'string' && (NUANCE_TONES as readonly string[]).includes(x);
}

/** Problems in the file; an empty list means every entry is usable. */
export function validateNuanceScales(file: NuanceScaleFile): string[] {
  const errors: string[] = [];
  for (const [id, g] of Object.entries(file.groups)) {
    for (const [word, v] of Object.entries(g.members)) if (!isIntensity(v)) errors.push(`group ${id}: ${word} intensity ${v} is not 1-5`);
  }
  for (const [senseId, e] of Object.entries(file.senses)) {
    const g = file.groups[e.nuanceGroup];
    if (!g) errors.push(`${senseId}: unknown group ${e.nuanceGroup}`);
    if (!isIntensity(e.intensity)) errors.push(`${senseId}: intensity ${e.intensity} is not 1-5`);
    if (e.nuanceTone !== undefined && !isNuanceTone(e.nuanceTone)) errors.push(`${senseId}: unknown tone ${e.nuanceTone}`);
    for (const w of e.compareWith ?? []) if (g && !(w in g.members)) errors.push(`${senseId}: compareWith ${w} is not in group ${e.nuanceGroup}`);
  }
  return errors;
}

function withScale(sense: EnrichedSense, e: NuanceSenseEntry | undefined, file: NuanceScaleFile): EnrichedSense {
  if (!e || !file.groups[e.nuanceGroup] || !isIntensity(e.intensity)) return sense;
  return {
    ...sense,
    nuanceGroup: e.nuanceGroup,
    intensity: e.intensity,
    ...(isNuanceTone(e.nuanceTone) ? { nuanceTone: e.nuanceTone } : {}),
    ...(e.compareWith && e.compareWith.length > 0 ? { compareWith: [...e.compareWith] } : {}),
  };
}

/** Copies the overlay onto matching senses; invalid entries are skipped, never thrown. Words
 * with no entry are returned as the same object. */
export function applyNuanceScales(words: ReadonlyMap<string, WordEnrichment>, file: NuanceScaleFile): Map<string, WordEnrichment> {
  const out = new Map<string, WordEnrichment>();
  for (const [h, w] of words) {
    if (!w.coreSenses.some((s) => s.senseId in file.senses)) {
      out.set(h, w);
      continue;
    }
    out.set(h, { ...w, coreSenses: w.coreSenses.map((s) => withScale(s, file.senses[s.senseId], file)) });
  }
  return out;
}

/** "4/5 ■■■■□" */
export function intensityGauge(intensity: number): string {
  const n = Math.max(0, Math.min(MAX_INTENSITY, Math.round(intensity)));
  return `${n}/${MAX_INTENSITY} ${'■'.repeat(n)}${'□'.repeat(MAX_INTENSITY - n)}`;
}

export interface ComparisonRow {
  word: string;
  intensity: number;
  current: boolean;
}

/** The comparison bar rows: this word and its compareWith words that the group knows, mildest
 * first. Empty when the sense has no group, intensity or comparison words. */
export function comparisonRows(sense: EnrichedSense, spelling: string, groups: Record<string, NuanceGroup>): ComparisonRow[] {
  const g = sense.nuanceGroup ? groups[sense.nuanceGroup] : undefined;
  if (!g || !sense.intensity || !sense.compareWith || sense.compareWith.length === 0) return [];
  const others = sense.compareWith
    .filter((w) => w !== spelling && isIntensity(g.members[w]))
    .map((w) => ({ word: w, intensity: g.members[w]!, current: false }));
  if (others.length === 0) return [];
  return [...others, { word: spelling, intensity: sense.intensity, current: true }].sort((a, b) => a.intensity - b.intensity || Number(b.current) - Number(a.current));
}
