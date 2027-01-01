/** Stage 14: the tone colour a word sense shows (lesson intro and Word Dex). Only a few senses
 * carry an editorial nuanceTone, so the rest fall back to fields every sense really has:
 *  1. nuanceTone (editorial overlay)
 *  2. connotation that starts with "Negative" / "Positive"
 *  3. register, each with its own colour: informal, literature, academic, official, formal
 *     (the more specific one wins, e.g. formal + official -> official)
 *  4. neutral
 * Undefined only when the sense has none of these (e.g. a bare test fixture). */
import type { EnrichedSense, NuanceTone } from '../types.js';

/** The editorial tones plus the register-only ones. The overlay's NUANCE_TONES is unchanged. */
export type DisplayTone = NuanceTone | 'academic' | 'official' | 'literature';

/** Register -> tone, most specific first. */
const REGISTER_TONES = ['informal', 'literature', 'academic', 'official', 'formal'] as const;

export function displayTone(sense: Partial<Pick<EnrichedSense, 'nuanceTone' | 'connotation' | 'register'>>): DisplayTone | undefined {
  if (sense.nuanceTone) return sense.nuanceTone;
  const connotation = (sense.connotation ?? '').trim().toLowerCase();
  if (connotation.startsWith('negative')) return 'negative';
  if (connotation.startsWith('positive')) return 'positive';
  const register: readonly string[] = sense.register ?? [];
  const fromRegister = REGISTER_TONES.find((t) => register.includes(t));
  if (fromRegister) return fromRegister;
  if (register.length > 0 || connotation) return 'neutral';
  return undefined;
}
