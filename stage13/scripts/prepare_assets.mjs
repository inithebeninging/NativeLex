#!/usr/bin/env node
/** Stage 13: prepares browser-servable static assets from Stage10/11's existing (read-only)
 * artifacts. Never writes back into stage10/ or stage11/ -- everything lands under
 * stage13/public/. Splits the Pilot50 bundle into per-chapter chunks (content-splitting +
 * cache-version requirement) instead of shipping one 5.4MB blob.
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE13_ROOT = join(__dirname, '..');
const REPO_ROOT = join(STAGE13_ROOT, '..');

const PILOT50_BUNDLE_PATH = join(REPO_ROOT, 'stage10', 'data', 'nativelex_bundle.json');
const LEARNING_POLICY_PATH = join(REPO_ROOT, 'stage11', 'config', 'learningPolicy.json');
const MASTERY_SIGNALS_PATH = join(REPO_ROOT, 'stage14', 'config', 'masterySignals.json');
const LEXICON_POLICY_PATH = join(REPO_ROOT, 'stage12', 'config', 'lexiconPolicy.json');
const WEB_DIST = join(REPO_ROOT, 'web', 'dist');
const STAGE14_ENRICHMENT_DIR = join(REPO_ROOT, 'stage14', 'data', 'enrichment');
const STAGE14_ARTICLES_DIR = join(REPO_ROOT, 'stage14', 'data', 'articles');
const STAGE14_PHRASES_PATH = join(REPO_ROOT, 'stage14', 'data', 'phrases', 'phrases_daily.json');

const PUBLIC = join(STAGE13_ROOT, 'public');
const DATA_OUT = join(PUBLIC, 'data', 'pilot50');
const CONFIG_OUT = join(PUBLIC, 'config');
const ENRICHMENT_OUT = join(PUBLIC, 'data', 'enrichment');
const ARTICLES_OUT = join(PUBLIC, 'data', 'articles');
const PHRASES_OUT = join(PUBLIC, 'data', 'phrases');

// Chapters come from Stage14's tier order (stage14/data/curriculum/curriculum_order.json, built by
// build_curriculum_order.py): one unit per sense, B2_1 ... C2_3, 22 words per chapter, so a single
// wave (WAVE_TARGET_DEFAULT = 22) is supplied from one chapter. A word whose senses sit in
// different tiers is in more than one chapter, each listing only the senses taught there.
const CURRICULUM_PATH = join(REPO_ROOT, 'stage14', 'data', 'curriculum', 'curriculum_order.json');
const CONTENT_VERSION = 'nativelex716-tier-v1';

function ensureDir(p) {
  mkdirSync(p, { recursive: true });
}

function run() {
  const bundle = JSON.parse(readFileSync(PILOT50_BUNDLE_PATH, 'utf-8'));
  const order = JSON.parse(readFileSync(CURRICULUM_PATH, 'utf-8'));
  const headwordIds = Object.keys(bundle.cards);
  ensureDir(DATA_OUT);
  ensureDir(CONFIG_OUT);

  const chapters = order.chapters.map((c) => c.headwordIds);
  const missing = chapters.flat().filter((h) => !bundle.cards[h]);
  if (missing.length > 0) throw new Error(`curriculum_order.json names ${missing.length} word(s) not in the bundle`);

  const manifestChapters = [];
  chapters.forEach((ids, chapterIndex) => {
    const idSet = new Set(ids);
    const cards = Object.fromEntries(ids.map((id) => [id, bundle.cards[id]]));
    const distractors = Object.fromEntries(ids.map((id) => [id, bundle.distractors[id] ?? []]));
    const explanations = Object.fromEntries(
      Object.entries(bundle.explanations).filter(([, e]) => idSet.has(e.a) || (e.b && idSet.has(e.b)))
    );
    const chapterBundle = {
      schemaVersion: bundle.schema_version,
      contentVersion: CONTENT_VERSION,
      chapterIndex,
      headwordIds: ids,
      cards,
      distractors,
      explanations,
    };
    const fileName = `chapter-${chapterIndex}.json`;
    const outPath = join(DATA_OUT, fileName);
    writeFileSync(outPath, JSON.stringify(chapterBundle));
    manifestChapters.push({ chapterIndex, headwordIds: ids, senseIdsByHeadword: order.chapters[chapterIndex].senseIdsByHeadword, path: `./data/pilot50/${fileName}`, byteSize: Buffer.byteLength(JSON.stringify(chapterBundle)) });
  });

  const manifest = {
    contentVersion: CONTENT_VERSION,
    poolId: 'pilot50',
    wordCount: headwordIds.length,
    chapterSize: order.chapterSize,
    tiers: order.tiers,
    chapters: manifestChapters,
  };
  writeFileSync(join(DATA_OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));

  copyFileSync(LEARNING_POLICY_PATH, join(CONFIG_OUT, 'learningPolicy.json'));
  copyFileSync(MASTERY_SIGNALS_PATH, join(CONFIG_OUT, 'masterySignals.json'));
  copyFileSync(LEXICON_POLICY_PATH, join(CONFIG_OUT, 'lexiconPolicy.json'));

  // Reuse the existing app's icon set verbatim (same aesthetic, no new image generation).
  ensureDir(PUBLIC);
  for (const icon of ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
    const src = join(WEB_DIST, icon);
    if (existsSync(src)) copyFileSync(src, join(PUBLIC, icon));
  }

  console.log(`prepared ${chapters.length} chapters (${headwordIds.length} words) -> ${DATA_OUT}`);
  console.log(`copied learningPolicy.json -> ${CONFIG_OUT}`);
}

/** Merges Stage14's directory-of-batch-files enrichment/article JSON into two single
 * fetch-friendly maps (browsers can't readdir) -- same read-only relationship every other block
 * in this file has with its source stage: stage14/data/ is never written to. */
function prepareStage14Content() {
  ensureDir(ENRICHMENT_OUT);
  ensureDir(ARTICLES_OUT);

  const enrichmentByHeadword = {};
  if (existsSync(STAGE14_ENRICHMENT_DIR)) {
    for (const file of readdirSync(STAGE14_ENRICHMENT_DIR).filter((f) => f.endsWith('.json'))) {
      const batch = JSON.parse(readFileSync(join(STAGE14_ENRICHMENT_DIR, file), 'utf-8'));
      for (const word of batch.words) enrichmentByHeadword[word.headwordId] = word;
    }
  }
  writeFileSync(join(ENRICHMENT_OUT, 'enrichment.json'), JSON.stringify(enrichmentByHeadword));

  const articlesById = {};
  if (existsSync(STAGE14_ARTICLES_DIR)) {
    for (const file of readdirSync(STAGE14_ARTICLES_DIR).filter((f) => f.endsWith('.json'))) {
      const article = JSON.parse(readFileSync(join(STAGE14_ARTICLES_DIR, file), 'utf-8'));
      articlesById[article.articleId] = article;
    }
  }
  writeFileSync(join(ARTICLES_OUT, 'articles.json'), JSON.stringify(articlesById));

  console.log(`prepared ${Object.keys(enrichmentByHeadword).length} enriched word(s) -> ${ENRICHMENT_OUT}`);
  console.log(`prepared ${Object.keys(articlesById).length} article(s) -> ${ARTICLES_OUT}`);

  // Phrase of the day (separate from lessons) -- copied as is.
  if (existsSync(STAGE14_PHRASES_PATH)) {
    ensureDir(PHRASES_OUT);
    copyFileSync(STAGE14_PHRASES_PATH, join(PHRASES_OUT, 'phrases_daily.json'));
    console.log(`prepared ${JSON.parse(readFileSync(STAGE14_PHRASES_PATH, 'utf-8')).phrases.length} daily phrase(s) -> ${PHRASES_OUT}`);
  }
}

run();
prepareStage14Content();
