import { describe, expect, it } from 'vitest';
import { AppState } from '../appState.js';
import { FixedClock } from '../../../stage11/src/types.js';
import { isHeadwordFullyGraduated } from '../../../stage14/src/lessonWave/crossWaveReview.js';
import { everShownHeadwordIds } from '../ui/views/wordDex.js';
import type { MasterySignalConfig } from '../../../stage14/src/mastery/types.js';

describe('pre-check + deep check mastery', () => {
  it('marks every core sense mastered (Word Dex: shown and mastered) and skips the word from lessons', () => {
    const app = new AppState();
    app.clock = new FixedClock(new Date('2027-01-01T00:00:00Z'));
    app.manifest = { chapters: [{ chapterIndex: 0, headwordIds: ['w1'], senseIdsByHeadword: { w1: ['w1s1', 'w1s2'] } }] } as never;
    app.enrichment = new Map([['w1', { headwordId: 'w1', coreSenses: [{ senseId: 'w1s1' }, { senseId: 'w1s2' }] }]]) as never;
    app.masterySignalConfig = { requiredDeepeningTypeCount: 2 } as MasterySignalConfig;

    app.markMasteredByCheck('w1');

    expect(everShownHeadwordIds(app.graduation)).toEqual(['w1']);
    expect(isHeadwordFullyGraduated('w1', app.graduation, app.masterySignalConfig, ['w1s1', 'w1s2'])).toBe(true);
    expect(app.isFullySkipped('w1')).toBe(true);
    expect(app.chapters[0]?.headwordIds).toEqual([]);
  });
});
