/** Stage 14: which wave lesson introduced each word. Uses the wave's own record
 * (WaveState.introducedAtLesson); words without one (saves from before it existed, practice
 * waves) are placed by their position in introducedHeadwordIds and the standard intake
 * (4 words in lesson 1, then 2 per lesson). */
import type { WaveState } from '../../../stage12/src/types.js';
import { newWordCapacity } from './lessonPacing.js';

export function lessonOfIntroduction(wave: Pick<WaveState, 'introducedHeadwordIds' | 'introducedAtLesson'>, headwordId: string): number | null {
  const recorded = wave.introducedAtLesson?.[headwordId];
  if (recorded !== undefined) return recorded;
  const i = wave.introducedHeadwordIds.indexOf(headwordId);
  if (i < 0) return null;
  let lesson = 1;
  while (i >= newWordCapacity(lesson)) lesson++;
  return lesson;
}

/** Words of the wave by the lesson that introduced them (lesson -> words, introduction order). */
export function wordsByLesson(wave: Pick<WaveState, 'introducedHeadwordIds' | 'introducedAtLesson'>): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const h of wave.introducedHeadwordIds) {
    const l = lessonOfIntroduction(wave, h)!;
    (out.get(l) ?? out.set(l, []).get(l)!).push(h);
  }
  return out;
}
