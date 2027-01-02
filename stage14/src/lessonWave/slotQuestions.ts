/** Stage 14: turns one lesson slot into a real question. Shared by Stage13's study view and the
 * Stage14 simulation, so the simulation measures exactly what the app serves.
 *
 * Each slot role has an ordered list of candidate generators (graduation-priority first). The
 * pick goes through passes, strictest first:
 *   1. a question TYPE not yet used in this lesson, built on an example sentence this learner
 *      has never been shown for this word, and not shown anywhere in this lesson;
 *   2. an unseen example (type may repeat);
 *   3. any example not already shown in this lesson;
 *   4. anything.
 * A slot pinned to a collocation (`requiresCollocation`, see collocationGuarantee.ts) only ever
 * takes a collocation question when one exists for the word.
 *
 * Generators pick their example sentence by seed, so every candidate is tried with a few seeds.
 * Candidate generators must not record anything: the caller records the question it serves.
 */
import type { Card, GeneratedQuestion, QuestionType } from '../../../stage10/src/types.js';
import type { EnrichedSense, SynonymDiscrimination, WordEnrichment } from '../types.js';
import type { GraduationState, MasterySignalConfig } from '../mastery/types.js';
import { missingSignalQuestionTypes } from '../mastery/graduationPriority.js';
import { leakGuarded } from '../generators/questionGuards.js';
import { generateSynonymDiscrimination as raw_generateSynonymDiscrimination } from '../generators/synonymDiscrimination.js';
import { generateRegisterChoiceQuestion as raw_generateRegisterChoiceQuestion, generateImpressionChoiceQuestion as raw_generateImpressionChoiceQuestion } from '../generators/discriminationScenario.js';
import { generateSenseContextBlank as raw_generateSenseContextBlank } from '../generators/senseContextBlank.js';
import { generateSenseDefinitionToWord as raw_generateSenseDefinitionToWord } from '../generators/senseDefinitionToWord.js';
import { generateSenseCollocationRecall as raw_generateSenseCollocationRecall } from '../generators/senseCollocationRecall.js';
import { generateCollocationRecallFromCorpus as raw_generateCollocationRecallFromCorpus } from '../generators/collocationRecallCorpus.js';
import { generateCollocationDiscrimination as raw_generateCollocationDiscrimination } from '../generators/collocationDiscrimination.js';
import { generatePrepositionBlank as raw_generatePrepositionBlank } from '../generators/prepositionBlank.js';
import { generateErrorFixChoice as raw_generateErrorFixChoice } from '../generators/errorFixChoice.js';
import type { CollocationTier } from './collocationGuarantee.js';
import type { SlotAssignment } from './types.js';

/** What the resolver needs from its host (app or simulation). `forcedType` / `adaptive` must
 * already apply the host's core-sense filter and must NOT record into question history. */
export interface SlotQuestionEnv {
  enrichment(headwordId: string): WordEnrichment | undefined;
  card(headwordId: string): Card | undefined;
  graduationFor(headwordId: string, senseId: string | null): GraduationState;
  masterySignalConfig: MasterySignalConfig;
  forcedType(headwordId: string, card: Card, type: QuestionType, seed: number): GeneratedQuestion | null;
  adaptive(headwordId: string, card: Card, priorityTypes: QuestionType[], seed: number): GeneratedQuestion | null;
}

/** Example sentences each word has already been shown with, in order of use (oldest first).
 * Persisted by the app; in-memory in the simulation. */
export interface ExampleMemory {
  used(headwordId: string): readonly string[];
  remember(headwordId: string, key: string): void;
}

export class InMemoryExampleMemory implements ExampleMemory {
  private byWord = new Map<string, string[]>();
  constructor(initial: Iterable<[string, string[]]> = []) {
    for (const [h, keys] of initial) this.byWord.set(h, [...keys]);
  }
  used(headwordId: string): readonly string[] {
    return this.byWord.get(headwordId) ?? [];
  }
  remember(headwordId: string, key: string): void {
    const list = (this.byWord.get(headwordId) ?? []).filter((k) => k !== key);
    list.push(key);
    this.byWord.set(headwordId, list.slice(-MAX_REMEMBERED_PER_WORD));
  }
  entries(): Array<[string, string[]]> {
    return Array.from(this.byWord.entries()).map(([h, k]) => [h, [...k]]);
  }
}

/** Matches the per-card example cap (Stage7 max_examples_per_word). */
export const MAX_REMEMBERED_PER_WORD = 20;

/** What one lesson has already served. */
export class LessonQuestionLog {
  readonly types = new Set<string>();
  readonly exampleKeys = new Set<string>();
  /** Every served question, for reporting. */
  readonly served: Array<{ headwordId: string; questionType: string; exampleKey: string | null; collocation: boolean }> = [];
}

/** Question types that test a collocation. chunk_blank is a weaker fallback (a phrase blank). */
export const COLLOCATION_QUESTION_TYPES = new Set<string>(['collocation_discrimination', 'preposition_blank', 'error_fix_choice', 'collocation_recall', 'collocation_choice', 'chunk_blank']);

/** Typed question types whose answer is the word itself -- what a conditional_production slot
 * serves. Anything else in that slot is the plain-review fallback, not production. */
export const PRODUCTION_QUESTION_TYPES = new Set<string>(['collocation_recall', 'definition_to_word', 'context_blank', 'inflection_blank']);

type Candidate = (seed: number) => GeneratedQuestion | null;

/** Review slots prefer deepening types while they make up at most this share of the lesson's
 * questions so far; measured in the simulation this puts deepening types at about 54% of
 * lesson questions (was about 30%). */
export const DEEPENING_SHARE_CAP = 0.7;

const SEED_TRIES = 3;
const SEED_STEP = 7919;

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/_{2,}/g, ' ').split(/[^a-z']+/).filter((t) => t.length > 0);
}

/** Which example sentence a question is built on, as a stable key (lower-cased text), or null
 * when it is not built on one (definition prompts, scenario questions). A blank or a swapped
 * word still matches: the sentence is the candidate whose words the question covers almost
 * entirely. */
export function exampleKeyOf(q: GeneratedQuestion, card: Card | undefined, enrichment: WordEnrichment | undefined): string | null {
  const texts: string[] = [];
  for (const e of card?.usage.examples ?? []) if (e.text) texts.push(e.text);
  for (const s of enrichment?.coreSenses ?? []) for (const e of s.contextExamples) texts.push(e.text);
  if (texts.length === 0) return null;
  const qTokens = new Set(tokens([q.prompt, ...(q.options ?? []).map((o) => o.label)].join(' ')));
  let best: { key: string; score: number } | null = null;
  for (const text of texts) {
    const t = tokens(text);
    if (t.length < 4) continue;
    const covered = t.filter((w) => qTokens.has(w)).length / t.length;
    if (covered >= 0.8 && (!best || covered > best.score)) best = { key: text.trim().toLowerCase(), score: covered };
  }
  return best?.key ?? null;
}

/** True for a sentence_reassembly question whose answer is more than one sentence -- those are
 * never served: reordering words across sentence boundaries is a different, much harder task. */
export function isMultiSentenceReassembly(q: GeneratedQuestion): boolean {
  if (q.questionType !== 'sentence_reassembly') return false;
  return /[.!?]["”’)\]]*\s+\S/.test(q.correctAnswer.trim());
}

/** Level-test question categories (all multiple choice): vocabulary range/frequency, nuance
 * discrimination, collocation choice. */
export type LevelTestCategory = 'vocabulary' | 'nuance' | 'collocation';
export const LEVEL_TEST_TYPES: Record<LevelTestCategory, readonly string[]> = {
  vocabulary: ['word_to_definition', 'context_meaning_choice'],
  nuance: ['synonym_meaning_discrimination', 'register_choice_discrimination', 'impression_choice_discrimination'],
  collocation: ['collocation_discrimination', 'collocation_choice', 'preposition_blank', 'error_fix_choice'],
};

export function discriminationResultType(disc: SynonymDiscrimination): QuestionType {
  if (disc.blankFillTest) return 'synonym_meaning_discrimination' as QuestionType;
  if (disc.registerChoice) return 'register_choice_discrimination' as QuestionType;
  return 'impression_choice_discrimination' as QuestionType;
}

export function createSlotQuestionResolver(env: SlotQuestionEnv) {
  const cardFor = (h: string) => env.card(h);
  const synonymDiscrimination = leakGuarded(raw_generateSynonymDiscrimination, cardFor);
  const registerChoice = leakGuarded(raw_generateRegisterChoiceQuestion, cardFor);
  const impressionChoice = leakGuarded(raw_generateImpressionChoiceQuestion, cardFor);
  const senseContextBlank = leakGuarded(raw_generateSenseContextBlank, cardFor);
  const senseDefinitionToWord = leakGuarded(raw_generateSenseDefinitionToWord, cardFor);
  const senseCollocationRecall = leakGuarded(raw_generateSenseCollocationRecall, cardFor);
  const collocationRecallFromCorpus = leakGuarded(raw_generateCollocationRecallFromCorpus, cardFor);
  const collocationDiscrimination = leakGuarded(raw_generateCollocationDiscrimination, cardFor);
  const prepositionBlank = leakGuarded(raw_generatePrepositionBlank, cardFor);
  const errorFixChoice = leakGuarded(raw_generateErrorFixChoice, cardFor);

  /** Stage10's generators build on the card's FIRST usable example. Handing them a card whose
   * examples start with the ones linked to the word's taught senses, rotated by seed, lets every
   * Stage10 type reach a taught-sense sentence and a different one for each seed. */
  function cardForStage10(headwordId: string, card: Card, seed: number): Card {
    const norm = (t: string) => t.toLowerCase().replace(/[“”"']/g, '').replace(/\s+/g, ' ').replace(/[\s.!?,;:]+$/, '').trim();
    const linked = new Set((env.enrichment(headwordId)?.coreSenses ?? []).flatMap((s) => s.contextExamples.map((e) => norm(e.text))));
    const examples = card.usage.examples;
    const isLinked = (e: Card['usage']['examples'][number]) => !!e.text && linked.has(norm(e.text));
    const rotate = <T,>(arr: T[]) => arr.map((_, i) => arr[(i + Math.abs(seed)) % arr.length]!);
    return { ...card, usage: { ...card.usage, examples: [...rotate(examples.filter(isLinked)), ...rotate(examples.filter((e) => !isLinked(e)))] } };
  }
  const forced = (headwordId: string, card: Card, type: QuestionType, seed: number) => env.forcedType(headwordId, cardForStage10(headwordId, card, seed), type, seed);
  const adaptive = (headwordId: string, card: Card, priority: QuestionType[], seed: number) => env.adaptive(headwordId, cardForStage10(headwordId, card, seed), priority, seed);

  function priorityTypes(headwordId: string, senseId: string | null): QuestionType[] {
    return missingSignalQuestionTypes(env.graduationFor(headwordId, senseId), env.masterySignalConfig) as QuestionType[];
  }

  /** The word's core senses rotated by seed, those still needing deepening diversity first. */
  function sensesByNeed(headwordId: string, seed: number): EnrichedSense[] {
    const senses = env.enrichment(headwordId)?.coreSenses ?? [];
    if (senses.length === 0) return [];
    const rotated = Array.from({ length: senses.length }, (_, i) => senses[(seed + i) % senses.length]!);
    const needs = rotated.filter((s) => env.graduationFor(headwordId, s.senseId).deepeningTypesSucceeded.length < env.masterySignalConfig.requiredDeepeningTypeCount);
    return needs.length > 0 ? [...needs, ...rotated.filter((s) => !needs.includes(s))] : rotated;
  }

  const inflections = (card: Card) => card.word.inflections_and_derivatives.map((i) => i.spelling);

  function discriminationCandidate(headwordId: string, spelling: string, sense: EnrichedSense, disc: SynonymDiscrimination): Candidate {
    return (seed) =>
      disc.blankFillTest
        ? synonymDiscrimination(headwordId, spelling, sense, disc, seed)
        : disc.registerChoice
          ? registerChoice(headwordId, spelling, sense, disc, seed)
          : disc.impressionChoice
            ? impressionChoice(headwordId, spelling, sense, disc, seed)
            : null;
  }

  function collocationCandidates(headwordId: string, card: Card, seed: number): Candidate[] {
    const spelling = card.word.spelling;
    const senses = env.enrichment(headwordId)?.coreSenses ?? [];
    // Rotated by seed so a word with several framings does not always ask the same one.
    const framings = [collocationDiscrimination, prepositionBlank, errorFixChoice];
    const out: Candidate[] = [];
    for (let i = 0; i < framings.length; i++) {
      const f = framings[(seed + i) % framings.length]!;
      for (const sense of senses) out.push((s) => f(headwordId, spelling, sense, card, s));
    }
    for (const sense of senses) {
      out.push((s) => senseCollocationRecall(headwordId, spelling, sense, card, s));
      out.push((s) => collocationRecallFromCorpus(headwordId, spelling, sense, card, s));
    }
    return out;
  }

  /** Per-sense deepening candidates, each sense's still-missing types first. */
  function senseDeepeningCandidates(headwordId: string, card: Card, seed: number): Candidate[] {
    const spelling = card.word.spelling;
    const out: Candidate[] = [];
    for (const sense of sensesByNeed(headwordId, seed)) {
      const priority = priorityTypes(headwordId, sense.senseId);
      const pairs = sense.synonymDiscriminations;
      const typed: Array<{ type: string; gen: Candidate }> = [
        ...Array.from({ length: pairs.length }, (_, i) => pairs[(seed + i) % pairs.length]!).map((d) => ({ type: discriminationResultType(d) as string, gen: discriminationCandidate(headwordId, spelling, sense, d) })),
        { type: 'context_blank', gen: (s) => senseContextBlank(headwordId, spelling, sense, s, inflections(card)) },
        { type: 'definition_to_word', gen: (s) => senseDefinitionToWord(headwordId, spelling, sense, s, inflections(card)) },
      ];
      if ((sense.collocationDiscriminations ?? []).length > 0) {
        typed.push(
          { type: 'collocation_discrimination', gen: (s) => collocationDiscrimination(headwordId, spelling, sense, card, s) },
          { type: 'preposition_blank', gen: (s) => prepositionBlank(headwordId, spelling, sense, card, s) },
          { type: 'error_fix_choice', gen: (s) => errorFixChoice(headwordId, spelling, sense, card, s) }
        );
      }
      const ordered = [...typed.filter((c) => priority.includes(c.type as QuestionType)), ...typed.filter((c) => !priority.includes(c.type as QuestionType))];
      out.push(...ordered.map((c) => c.gen));
    }
    return out;
  }

  function senseProductionCandidates(headwordId: string, card: Card, seed: number): Candidate[] {
    const spelling = card.word.spelling;
    const senses = env.enrichment(headwordId)?.coreSenses ?? [];
    const rotated = Array.from({ length: senses.length }, (_, i) => senses[(seed + i) % senses.length]!);
    const out: Candidate[] = [];
    for (const sense of rotated) {
      out.push(
        (s) => senseCollocationRecall(headwordId, spelling, sense, card, s),
        (s) => collocationRecallFromCorpus(headwordId, spelling, sense, card, s),
        (s) => senseDefinitionToWord(headwordId, spelling, sense, s, inflections(card)),
        (s) => senseContextBlank(headwordId, spelling, sense, s, inflections(card))
      );
    }
    return out;
  }

  function subTypeCandidates(slot: SlotAssignment, headwordId: string, card: Card, seed: number): Candidate[] {
    const spelling = card.word.spelling;
    const senses = sensesByNeed(headwordId, seed);
    switch (slot.deepeningSubType) {
      case 'nuance':
        // Situational register/impression fit, never a plain blank-fill.
        return senses.flatMap((sense) => sense.synonymDiscriminations.filter((d) => d.registerChoice || d.impressionChoice).map((d) => discriminationCandidate(headwordId, spelling, sense, d)));
      case 'novel_sentence':
        // A context blank from the sense's second-or-later example (the first one is the intro's).
        return senses.filter((s) => s.contextExamples.length >= 2).map((sense) => (s: number) => senseContextBlank(headwordId, spelling, { ...sense, contextExamples: sense.contextExamples.slice(1) }, s, inflections(card)));
      case 'synonym_discrimination':
        return senses.flatMap((sense) => sense.synonymDiscriminations.filter((d) => d.blankFillTest).map((d) => discriminationCandidate(headwordId, spelling, sense, d)));
      case 'collocation_discrimination':
        return [...collocationCandidates(headwordId, card, seed), (s) => forced(headwordId, card, 'collocation_choice', s), (s) => forced(headwordId, card, 'chunk_blank', s)];
      default:
        return [];
    }
  }

  /** Word-level Stage10 types tried after the role's own chain, so a lesson can still vary its
   * question types when the role-specific content is thin. They carry no sense, so they never
   * count toward a sense's deepening diversity. */
  const GENERIC_TYPES: QuestionType[] = ['context_meaning_choice', 'context_blank', 'collocation_choice', 'chunk_blank', 'inflection_blank', 'spelling_confusion', 'sentence_reassembly', 'word_to_definition'];
  const genericCandidates = (headwordId: string, card: Card): Candidate[] => GENERIC_TYPES.map((t) => (s: number) => forced(headwordId, card, t, s));

  /** Keeps only questions of a deepening type (masterySignals deepening_types). */
  const isDeepening = (type: string) => env.masterySignalConfig.deepeningTypes.has(type);
  const deepeningOnly = (cs: Candidate[]): Candidate[] => cs.map((c) => (s: number) => { const q = c(s); return q && isDeepening(q.questionType) ? q : null; });

  const deepeningReviewCandidates = (headwordId: string, card: Card, seed: number): Candidate[] =>
    deepeningOnly([...senseDeepeningCandidates(headwordId, card, seed), (s) => forced(headwordId, card, 'context_blank', s), (s) => forced(headwordId, card, 'context_meaning_choice', s)]);

  function candidatesFor(slot: SlotAssignment, headwordId: string, card: Card, seed: number, introKnownAlready: boolean): Candidate[] {
    if (slot.role === 'context_intro') {
      return [
        ...(introKnownAlready ? senseDeepeningCandidates(headwordId, card, seed) : []),
        (s) => forced(headwordId, card, 'context_blank', s),
        (s) => forced(headwordId, card, 'context_meaning_choice', s),
        (s) => adaptive(headwordId, card, [], s),
        ...senseDeepeningCandidates(headwordId, card, seed),
        ...senseProductionCandidates(headwordId, card, seed),
        ...genericCandidates(headwordId, card),
      ];
    }
    if (slot.role === 'deepening_discrimination') {
      return [
        ...subTypeCandidates(slot, headwordId, card, seed),
        ...senseDeepeningCandidates(headwordId, card, seed),
        (s) => forced(headwordId, card, 'collocation_choice', s),
        (s) => forced(headwordId, card, 'chunk_blank', s),
        (s) => forced(headwordId, card, 'context_meaning_choice', s),
        (s) => adaptive(headwordId, card, [], s),
        ...genericCandidates(headwordId, card),
      ];
    }
    if (slot.role === 'conditional_production') {
      // Typed production of the word itself, tied to a real sense; never multiple choice, never
      // 'candidate'. inflection_blank qualifies once the core-sense filter has linked it to a sense.
      const typedInflection: Candidate = (s) => {
        const q = forced(headwordId, card, 'inflection_blank', s);
        return q && q.senseId && q.senseId !== 'candidate' ? q : null;
      };
      return [...senseProductionCandidates(headwordId, card, seed), typedInflection];
    }
    // A word introduced earlier in this same lesson: an easy recognition check first.
    if (slot.reviewSource === 'today') {
      return [
        (s) => forced(headwordId, card, 'context_meaning_choice', s),
        (s) => forced(headwordId, card, 'word_to_definition', s),
        (s) => adaptive(headwordId, card, priorityTypes(headwordId, null), s),
        ...genericCandidates(headwordId, card),
      ];
    }
    // cumulative_review: deepening-type questions first when the word has them (nuance, synonym,
    // context, collocation framings), then adaptive review biased toward its missing signals.
    return [
      ...deepeningReviewCandidates(headwordId, card, seed),
      (s) => adaptive(headwordId, card, priorityTypes(headwordId, null), s),
      ...senseDeepeningCandidates(headwordId, card, seed),
      ...genericCandidates(headwordId, card),
      ...senseProductionCandidates(headwordId, card, seed),
    ];
  }

  function select(candidates: Candidate[], seed: number, headwordId: string, card: Card, log: LessonQuestionLog, memory: ExampleMemory, accept: (q: GeneratedQuestion) => boolean = () => true): GeneratedQuestion | null {
    const enrichment = env.enrichment(headwordId);
    const cache = new Map<string, { q: GeneratedQuestion; key: string | null } | null>();
    const get = (i: number, k: number) => {
      const id = `${i}:${k}`;
      if (!cache.has(id)) {
        const q = candidates[i]!(seed + k * SEED_STEP);
        cache.set(id, q && accept(q) && !isMultiSentenceReassembly(q) ? { q, key: exampleKeyOf(q, card, enrichment) } : null);
      }
      return cache.get(id)!;
    };
    const used = new Set(memory.used(headwordId));
    const notInLesson = (key: string | null) => key === null || !log.exampleKeys.has(key);
    const unseen = (key: string | null) => notInLesson(key) && (key === null || !used.has(key));
    // A new type that also closes one of the question's own sense's missing graduation signals
    // beats a new type that only adds variety.
    const closesSignal = (q: GeneratedQuestion) => priorityTypes(headwordId, q.senseId && q.senseId !== 'candidate' ? q.senseId : null).includes(q.questionType);
    const passes: Array<(r: { q: GeneratedQuestion; key: string | null }) => boolean> = [
      (r) => !log.types.has(r.q.questionType) && unseen(r.key) && closesSignal(r.q),
      (r) => !log.types.has(r.q.questionType) && unseen(r.key),
      (r) => !log.types.has(r.q.questionType) && notInLesson(r.key),
      (r) => unseen(r.key),
      (r) => notInLesson(r.key),
      () => true,
    ];
    for (const pass of passes) {
      for (let i = 0; i < candidates.length; i++) {
        for (let k = 0; k < SEED_TRIES; k++) {
          const r = get(i, k);
          if (r && pass(r)) return r.q;
        }
      }
    }
    return null;
  }

  /** One multiple-choice question of `category` that tests exactly `sense` -- the level test's
   * building block. Same generators and leak guards as lesson questions; null if this sense has no
   * such question. */
  function levelTestQuestion(headwordId: string, card: Card, sense: EnrichedSense, category: LevelTestCategory, seed: number): GeneratedQuestion | null {
    const spelling = card.word.spelling;
    // Stage10's vocabulary generators define the card's FIRST sense; moving the tested sense to the
    // front makes them ask exactly that sense's own WordNet definition.
    const senseFirst = (c: Card): Card => ({ ...c, senses: [...c.senses.filter((x) => x.sense_id === sense.senseId), ...c.senses.filter((x) => x.sense_id !== sense.senseId)] });
    const candidates: Candidate[] =
      category === 'vocabulary'
        ? LEVEL_TEST_TYPES.vocabulary.map((t) => (s: number) => env.forcedType(headwordId, senseFirst(cardForStage10(headwordId, card, s)), t as QuestionType, s))
        : category === 'nuance'
          ? sense.synonymDiscriminations.map((d) => discriminationCandidate(headwordId, spelling, sense, d))
          : [
              (s: number) => collocationDiscrimination(headwordId, spelling, sense, card, s),
              (s: number) => forced(headwordId, card, 'collocation_choice' as QuestionType, s),
              (s: number) => prepositionBlank(headwordId, spelling, sense, card, s),
              (s: number) => errorFixChoice(headwordId, spelling, sense, card, s),
            ];
    for (const c of candidates) {
      for (let k = 0; k < SEED_TRIES * 2; k++) {
        const q = c(seed + k * SEED_STEP);
        if (q && q.answerMode === 'multiple_choice' && (q.options?.length ?? 0) >= 2 && q.senseId === sense.senseId && LEVEL_TEST_TYPES[category].includes(q.questionType)) return q;
      }
    }
    return null;
  }

  /** Records a served question into the lesson log and the word's example memory. */
  function recordServed(q: GeneratedQuestion, log: LessonQuestionLog, memory: ExampleMemory): void {
    const key = exampleKeyOf(q, env.card(q.headwordId), env.enrichment(q.headwordId));
    log.types.add(q.questionType);
    if (key) {
      log.exampleKeys.add(key);
      memory.remember(q.headwordId, key);
    }
    log.served.push({ headwordId: q.headwordId, questionType: q.questionType, exampleKey: key, collocation: COLLOCATION_QUESTION_TYPES.has(q.questionType) });
  }

  function resolveSlotQuestion(slot: SlotAssignment, card: Card, seed: number, log: LessonQuestionLog, memory: ExampleMemory, introKnownAlready = false): GeneratedQuestion | null {
    const headwordId = slot.headwordId;
    const enrichmentForKey = env.enrichment(headwordId);
    const freshInLesson = (x: GeneratedQuestion) => { const k = exampleKeyOf(x, card, enrichmentForKey); return k === null || !log.exampleKeys.has(k); };
    if (slot.requiresCollocation) {
      // A word can have 2 questions in a lesson: a sentence not shown yet in this lesson first
      // (collocation, then chunk), and only then one already shown.
      const collocation = () => collocationCandidates(headwordId, card, seed);
      const chunk = (): Candidate[] => [(s) => forced(headwordId, card, 'chunk_blank', s)];
      for (const accept of [freshInLesson, undefined]) {
        const q = select(collocation(), seed, headwordId, card, log, memory, accept) ?? select(chunk(), seed, headwordId, card, log, memory, accept);
        if (q) return q;
      }
    }
    // A review (today's check included) takes a deepening-type question whenever the word has one
    // on a sentence not yet shown in this lesson, even if that type already appeared in the lesson.
    const deepServed = log.served.filter((x) => isDeepening(x.questionType)).length;
    if (slot.role === 'cumulative_review' && (deepServed + 1) / (log.served.length + 1) <= DEEPENING_SHARE_CAP) {
      // Today's check stays an easy one: only the context types (meaning in context, context blank).
      const easyContext: Candidate[] = [(s) => forced(headwordId, card, 'context_meaning_choice', s), (s) => forced(headwordId, card, 'context_blank', s)];
      const deepening = slot.reviewSource === 'today' ? deepeningOnly(easyContext) : deepeningReviewCandidates(headwordId, card, seed);
      const q = select(deepening, seed, headwordId, card, log, memory, freshInLesson);
      if (q) return q;
    }
    // Today's check is extra: it never repeats an example already shown in this lesson -- no
    // question at all beats a repeat (sentence-free types like word_to_definition still qualify).
    const q = select(candidatesFor(slot, headwordId, card, seed, introKnownAlready), seed, headwordId, card, log, memory, slot.reviewSource === 'today' ? freshInLesson : undefined);
    // No production content at all: a plain review question instead (not production).
    if (!q && slot.role === 'conditional_production') return select([(s) => adaptive(headwordId, card, [], s)], seed, headwordId, card, log, memory);
    return q;
  }

  /** 2 = a real collocation question exists, 1 = only a chunk blank, 0 = neither. */
  function collocationTier(headwordId: string): CollocationTier {
    const card = env.card(headwordId);
    if (!card) return 0;
    if (collocationCandidates(headwordId, card, 1).some((c) => c(1) !== null)) return 2;
    return forced(headwordId, card, 'chunk_blank', 1) ? 1 : 0;
  }

  return { resolveSlotQuestion, recordServed, collocationTier, select, senseDeepeningCandidates, senseProductionCandidates, collocationCandidates, levelTestQuestion };
}

export type SlotQuestionResolver = ReturnType<typeof createSlotQuestionResolver>;
