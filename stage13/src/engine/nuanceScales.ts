/** Synonym intensity overlay (stage14/data/nuance/nuance_scales.json), bundled with the app so it
 * works offline and needs no asset rebuild. Applied onto the enrichment map at load time. */
import raw from '../../../stage14/data/nuance/nuance_scales.json';
import type { NuanceScaleFile } from '../../../stage14/src/nuance/nuanceScale.js';

export const NUANCE_SCALES = raw as NuanceScaleFile;
