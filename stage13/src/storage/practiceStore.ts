/** Practice lessons (unlocked levels) the learner has finished, kept in localStorage only --
 * outside the app state envelope, so saves and account sync (user_sync) are unchanged. A key is
 * "chapterIndex:part:lessonIndex". Only this mark is kept; practice records nothing else. */
export const PRACTICE_DONE_KEY = 'practiceLessonsDone';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function practiceLessonKey(chapterIndex: number, part: number, lessonIndex: number): string {
  return `${chapterIndex}:${part}:${lessonIndex}`;
}

export function loadPracticeDone(store: KeyValueStorage | null = storage()): Set<string> {
  try {
    const raw = JSON.parse(store?.getItem(PRACTICE_DONE_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

export function markPracticeDone(key: string, store: KeyValueStorage | null = storage()): void {
  const done = loadPracticeDone(store);
  if (done.has(key)) return;
  done.add(key);
  store?.setItem(PRACTICE_DONE_KEY, JSON.stringify([...done]));
}

export function clearPracticeDone(store: KeyValueStorage | null = storage()): void {
  store?.setItem(PRACTICE_DONE_KEY, JSON.stringify([]));
}
