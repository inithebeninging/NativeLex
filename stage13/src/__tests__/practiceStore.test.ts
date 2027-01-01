import { describe, expect, it } from 'vitest';
import { clearPracticeDone, loadPracticeDone, markPracticeDone, practiceLessonKey, PRACTICE_DONE_KEY } from '../storage/practiceStore.js';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('practice lesson done marks', () => {
  it('marks once, reads back, clears; broken data reads as none', () => {
    const s = memStore();
    const key = practiceLessonKey(21, 0, 5);
    expect(key).toBe('21:0:5');
    markPracticeDone(key, s);
    markPracticeDone(key, s);
    expect([...loadPracticeDone(s)]).toEqual(['21:0:5']);
    clearPracticeDone(s);
    expect(loadPracticeDone(s).size).toBe(0);
    s.setItem(PRACTICE_DONE_KEY, '{bad');
    expect(loadPracticeDone(s).size).toBe(0);
  });
});
