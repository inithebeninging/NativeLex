import { describe, expect, it } from 'vitest';
import { loadPool } from '../contentBundleLoader.js';

describe('contentBundleLoader', () => {
  it('loads Pilot50 (50 words) from Stage10 data unmodified', () => {
    const words = loadPool('pilot50');
    expect(words).toHaveLength(50);
    expect(words[0]!.headwordId).toBeTruthy();
  });

  it('loads Beta600 (600 words) from Stage12 own summary export', () => {
    const words = loadPool('beta600');
    expect(words).toHaveLength(600);
  });

  it('caches loaded pools (same array identity on second call)', () => {
    const a = loadPool('pilot50');
    const b = loadPool('pilot50');
    expect(a).toBe(b);
  });
});
