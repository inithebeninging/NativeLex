/** Stage 13: browser-side loader for Stage14's article content, same pattern and same
 * degrade-to-empty-on-failure reasoning as browserEnrichmentLoader.ts.
 */
import type { Article } from '../../../stage14/src/articles/types.js';

let cached: Map<string, Article> | null = null;

export async function loadArticlesMap(basePath = './data/articles/'): Promise<Map<string, Article>> {
  if (cached) return cached;
  try {
    const res = await fetch(`${basePath}articles.json`);
    if (!res.ok) throw new Error(`articles fetch failed: ${res.status}`);
    const raw: Record<string, Article> = await res.json();
    cached = new Map(Object.entries(raw));
  } catch {
    cached = new Map();
  }
  return cached;
}
