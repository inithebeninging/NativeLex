import { describe, expect, it } from 'vitest';
import { displayTone } from './displayTone.js';

describe('displayTone', () => {
  it('editorial tone first, then connotation, then register', () => {
    expect(displayTone({ nuanceTone: 'offensive', connotation: 'Negative: bad', register: ['formal'] })).toBe('offensive');
    expect(displayTone({ connotation: 'Negative: suggests something bad', register: ['formal'] })).toBe('negative');
    expect(displayTone({ connotation: 'Positive; presents it well', register: ['neutral'] })).toBe('positive');
    expect(displayTone({ connotation: 'Neutral to positive.', register: ['informal'] })).toBe('informal');
    expect(displayTone({ connotation: 'Neutral: no strong feeling', register: ['academic'] })).toBe('academic');
    expect(displayTone({ connotation: 'Neutral', register: ['formal'] })).toBe('formal');
    expect(displayTone({ connotation: 'Neutral', register: ['official'] })).toBe('official');
    expect(displayTone({ connotation: 'Neutral', register: ['literature'] })).toBe('literature');
    expect(displayTone({ connotation: 'Neutral', register: ['formal', 'official'] })).toBe('official');
    expect(displayTone({ connotation: 'Neutral', register: ['academic', 'formal'] })).toBe('academic');
    expect(displayTone({ connotation: 'Neutral: no strong feeling', register: ['neutral'] })).toBe('neutral');
    expect(displayTone({})).toBeUndefined();
  });
});
