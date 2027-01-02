import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentStore } from '../engine/browserContentLoader.js';
import { buildOrchestratorConfig, buildAdaptiveWeightConfig } from '../engine/browserConfigLoader.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = join(__dirname, '..', '..', 'public');

const originalFetch = globalThis.fetch;

beforeAll(() => {
  // Mocks ONLY the transport (fetch -> disk read of the SAME files the real app serves) --
  // the loader logic under test (manifest parsing, chapter merging, config expansion) is real.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^\.\//, '');
    const path = join(PUBLIC_ROOT, url);
    const body = readFileSync(path, 'utf-8');
    return new Response(body, { status: 200 });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe('ContentStore (browser content loader) against the real prepared Pilot50 assets', () => {
  it('loads the tier-ordered manifest: 38 chapters covering all 716 words (Core220 + 496 expansion), every sense once', async () => {
    const store = new ContentStore('data/pilot50/');
    const manifest = await store.loadManifest();
    expect(manifest.wordCount).toBe(716);
    expect(manifest.chapters).toHaveLength(38);
    expect(new Set(manifest.chapters.flatMap((c) => c.headwordIds)).size).toBe(716);
    const senses = manifest.chapters.flatMap((c) => Object.values(c.senseIdsByHeadword).flat());
    expect(new Set(senses).size).toBe(senses.length);
    expect(senses).toHaveLength(884);
  });

  it('ensureChaptersLoadedUpTo(0) loads only chapter 0, not later chapters', async () => {
    const store = new ContentStore('data/pilot50/');
    await store.ensureChaptersLoadedUpTo(0);
    expect(store.isChapterLoaded(0)).toBe(true);
    expect(store.isChapterLoaded(1)).toBe(false);
  });

  it('merged bundle and word summaries reflect real card data after loading a chapter', async () => {
    const store = new ContentStore('data/pilot50/');
    const manifest = await store.loadManifest();
    await store.ensureChaptersLoadedUpTo(0);
    const firstId = manifest.chapters[0]!.headwordIds[0]!;
    const card = store.getCard(firstId);
    expect(card?.word.headword_id).toBe(firstId);
    const summary = store.getWordSummary(firstId);
    expect(summary?.headwordId).toBe(firstId);
    const bundle = store.getMergedBundle();
    expect(Object.keys(bundle.cards)).toHaveLength(22);
  });
});

describe('browserConfigLoader against the real prepared learningPolicy.json', () => {
  it('builds an OrchestratorConfig with the real ability mapping and request retention', async () => {
    const config = await buildOrchestratorConfig();
    expect(config.requestRetention).toBeGreaterThan(0);
    expect(config.abilityQuestionTypeMapping.recognition.length).toBeGreaterThan(0);
  });

  it('expands the combined collocation_chunk_semantic_distinction key for both abilities', async () => {
    const config = await buildAdaptiveWeightConfig();
    const newWeights = config.initialAbilityWeights.new;
    expect(newWeights.collocation_chunk).toBe(newWeights.semantic_distinction);
  });
});
