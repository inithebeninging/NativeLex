/** Phrases the learner has been shown (phrase of the day on Home / lesson summary), kept in
 * localStorage only -- separate from the app state envelope, so saves and account sync
 * (user_sync) are unchanged. Maps phrase id -> local date first seen. */
export const SEEN_PHRASES_KEY = 'seenPhrases';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadSeenPhrases(store: KeyValueStorage | null = storage()): Record<string, string> {
  try {
    const raw = JSON.parse(store?.getItem(SEEN_PHRASES_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

/** Records a phrase as seen (first date kept). Returns true when it was new. */
export function markPhraseSeen(id: string, localDate: string, store: KeyValueStorage | null = storage()): boolean {
  const seen = loadSeenPhrases(store);
  if (seen[id]) return false;
  seen[id] = localDate;
  store?.setItem(SEEN_PHRASES_KEY, JSON.stringify(seen));
  return true;
}

export function clearSeenPhrases(store: KeyValueStorage | null = storage()): void {
  store?.setItem(SEEN_PHRASES_KEY, JSON.stringify({}));
}
