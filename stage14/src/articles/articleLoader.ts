/** Stage 14: loads bundled article JSON from data/articles/*.json. Mirrors enrichmentLoader.ts's
 * structure (duplicate-id detection, Map keyed by articleId) for consistency with the rest of
 * Stage14's data layer.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Article } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ARTICLES_DIR = join(__dirname, '..', '..', 'data', 'articles');

export function loadAllArticles(dir: string = ARTICLES_DIR): Map<string, Article> {
  const out = new Map<string, Article>();
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return out; // no articles authored yet -- an empty map is a valid, honest state, not an error
  }
  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(dir, file), 'utf-8')) as Article;
    if (out.has(raw.articleId)) {
      throw new Error(`Duplicate articleId '${raw.articleId}' found in ${file} -- already loaded from a previous file`);
    }
    out.set(raw.articleId, raw);
  }
  return out;
}
