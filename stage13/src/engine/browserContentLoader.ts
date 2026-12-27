/** Stage 13: browser-side replacement for Stage10's dataLoader.ts (readFileSync) and Stage12's
 * contentBundleLoader.ts (also readFileSync) -- both are Node-only by design and explicitly
 * meant to be swapped for a fetch-based loader when connecting a real web app (see Stage12
 * README section 11). The REUSED engines (Stage10 generators/questionFactory, Stage12
 * curriculum/myLexicon) are untouched; only the "where do the JSON bytes come from" layer is
 * new here.
 *
 * Chapters are fetched progressively (only up to the chapter the learner has reached, plus one
 * ahead for a smooth next-chapter transition) rather than the whole 5.4MB bundle up front --
 * each chapter file and the manifest carry a contentVersion for cache-busting.
 */
import type { Card, DataBundle, DistractorRecord, ExplanationRecord } from '../../../stage10/src/types.js';
import type { WordSummary } from '../../../stage12/src/types.js';

export interface ChapterManifestEntry {
  chapterIndex: number;
  headwordIds: string[];
  /** The senses this chapter teaches for each of its words (a word can be in several chapters,
   * one per tier its senses sit in). */
  senseIdsByHeadword: Record<string, string[]>;
  path: string;
  byteSize: number;
}

export interface ContentManifest {
  contentVersion: string;
  poolId: string;
  wordCount: number;
  chapterSize: number;
  chapters: ChapterManifestEntry[];
}

interface ChapterFile {
  schemaVersion: string;
  contentVersion: string;
  chapterIndex: number;
  headwordIds: string[];
  cards: Record<string, Card>;
  distractors: Record<string, DistractorRecord[]>;
  explanations: Record<string, ExplanationRecord>;
}

function summarizeCard(headwordId: string, card: Card, distractors: DistractorRecord[]): WordSummary {
  const kinds = new Set(distractors.filter((d) => d.status === 'validated_distractor').map((d) => d.kind));
  const usage = card.usage;
  const contrast = card.contrast;
  return {
    headwordId,
    spelling: card.word.spelling,
    posList: card.word.pos_list ?? [],
    senseCount: card.senses.length,
    hasMultipleSenses: card.senses.length > 1,
    exampleCount: usage.examples.length,
    collocationCount: usage.collocations.length,
    chunkCount: usage.chunks.length,
    phrasalVerbCount: usage.phrasal_verbs.length,
    hasPronunciation: !!(card.word.us_pronunciation_arpabet || card.word.ipa),
    chunkPhrases: usage.chunks.map((c) => c.phrase).filter(Boolean),
    phrasalVerbPhrases: usage.phrasal_verbs.map((c) => c.phrase).filter(Boolean),
    collocationPairs: usage.collocations.filter((c) => c.head && c.dependent).map((c) => ({ head: c.head, dependent: c.dependent })),
    spellingConfusableCount: contrast.spelling_confusables.length,
    spellingConfusablesSample: contrast.spelling_confusables.slice(0, 5).map((c) => c.headword_id).filter((x): x is string => !!x),
    pronunciationConfusableCount: contrast.pronunciation_confusables.length,
    pronunciationConfusablesSample: contrast.pronunciation_confusables.slice(0, 5).map((c) => c.headword_id).filter((x): x is string => !!x),
    hasValidatedSemanticDistractors: kinds.has('semantic'),
    hasValidatedSpellingDistractors: kinds.has('spelling'),
    hasValidatedPronunciationDistractors: kinds.has('pronunciation'),
    hasValidatedGrammarDistractors: kinds.has('grammar'),
  };
}

export class ContentStore {
  private manifest: ContentManifest | null = null;
  private loadedChapters = new Set<number>();
  private cards: Record<string, Card> = {};
  private distractors: Record<string, DistractorRecord[]> = {};
  private explanations: Record<string, ExplanationRecord> = {};
  private summaries = new Map<string, WordSummary>();
  private readonly basePath: string;

  constructor(basePath = './data/pilot50/') {
    this.basePath = basePath;
  }

  async loadManifest(): Promise<ContentManifest> {
    if (this.manifest) return this.manifest;
    const res = await fetch(`${this.basePath}manifest.json`);
    if (!res.ok) throw new Error(`content manifest fetch failed: ${res.status}`);
    this.manifest = await res.json();
    return this.manifest!;
  }

  async ensureChaptersLoadedUpTo(chapterIndex: number): Promise<void> {
    const manifest = await this.loadManifest();
    const targets = manifest.chapters.filter((c) => c.chapterIndex <= chapterIndex && !this.loadedChapters.has(c.chapterIndex));
    await Promise.all(targets.map((entry) => this.loadChapter(entry)));
  }

  /** Fetches one chapter ahead of `chapterIndex` in the background, without blocking the
   * caller -- a smooth transition into the next chapter, not a requirement to proceed. */
  prefetchNextChapter(chapterIndex: number): void {
    this.loadManifest().then((manifest) => {
      const next = manifest.chapters.find((c) => c.chapterIndex === chapterIndex + 1);
      if (next && !this.loadedChapters.has(next.chapterIndex)) {
        this.loadChapter(next).catch(() => undefined);
      }
    });
  }

  private async loadChapter(entry: ChapterManifestEntry): Promise<void> {
    if (this.loadedChapters.has(entry.chapterIndex)) return;
    const res = await fetch(entry.path);
    if (!res.ok) throw new Error(`chapter ${entry.chapterIndex} fetch failed: ${res.status}`);
    const chapter: ChapterFile = await res.json();
    Object.assign(this.cards, chapter.cards);
    Object.assign(this.distractors, chapter.distractors);
    Object.assign(this.explanations, chapter.explanations);
    for (const id of chapter.headwordIds) {
      this.summaries.set(id, summarizeCard(id, chapter.cards[id]!, chapter.distractors[id] ?? []));
    }
    this.loadedChapters.add(entry.chapterIndex);
  }

  isChapterLoaded(chapterIndex: number): boolean {
    return this.loadedChapters.has(chapterIndex);
  }

  getCard(headwordId: string): Card | undefined {
    return this.cards[headwordId];
  }

  getWordSummary(headwordId: string): WordSummary | undefined {
    return this.summaries.get(headwordId);
  }

  getWordSummaries(headwordIds: string[]): WordSummary[] {
    return headwordIds.map((id) => this.summaries.get(id)).filter((w): w is WordSummary => !!w);
  }

  /** The merged DataBundle shape Stage10's questionFactory/generators expect -- grows as more
   * chapters load; generators gracefully degrade (fewer distractor options) for any cross-
   * chapter reference that hasn't loaded yet, never crash. */
  getMergedBundle(): DataBundle {
    return {
      schema_version: this.manifest?.contentVersion ?? 'unknown',
      phase: 'pilot_50',
      word_count: Object.keys(this.cards).length,
      cards: this.cards,
      distractors: this.distractors,
      explanations: this.explanations,
      beta600_gap_fill_summary: null,
    };
  }
}
