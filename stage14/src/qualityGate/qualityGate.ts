/** Stage 14: content quality gate for adding words to the pool.
 *
 * A sense is admitted only when
 *   1. at least QUALITY_GATE_CONFIG.minDeepTypes deep (advanced) question types can be built for
 *      it, each with at least one clean question, and
 *   2. none of the questions the app would serve for it has a spoiler or a meaning mismatch.
 *
 * "Served" means: what the production generators return after the same leak guard lessons use
 * (leakGuarded). The gate then re-checks each one independently, so a guard that misses
 * something is caught here instead of in a lesson:
 *   spoiler  - the answer (target word or its forms) is shown in the prompt; or the correct
 *              option's text appears in the prompt (multiple choice)
 *   mismatch - the question is tagged with a different sense than the one it was built for
 *   broken   - multiple choice with < 2 options, not exactly one correct option, duplicate
 *              options, or a correctAnswer that is not the correct option's label
 * A word is admitted with its passing senses; a word with no passing sense is rejected.
 */
import type { Card, GeneratedQuestion } from '../../../stage10/src/types.js';
import { promptRevealsAnswer, targetForms } from '../../../stage10/src/generators/answerLeak.js';
import type { EnrichedSense, WordEnrichment } from '../types.js';
import { leakGuarded } from '../generators/questionGuards.js';
import { generateSynonymDiscrimination } from '../generators/synonymDiscrimination.js';
import { generateRegisterChoiceQuestion, generateImpressionChoiceQuestion } from '../generators/discriminationScenario.js';
import { generateCollocationDiscrimination } from '../generators/collocationDiscrimination.js';
import { generatePrepositionBlank } from '../generators/prepositionBlank.js';
import { generateErrorFixChoice } from '../generators/errorFixChoice.js';
import { generateSenseCollocationRecall } from '../generators/senseCollocationRecall.js';
import { generateCollocationRecallFromCorpus } from '../generators/collocationRecallCorpus.js';

export const QUALITY_GATE_CONFIG = {
  minDeepTypes: 2,
  seedsPerGenerator: 8,
  seedStep: 7919,
} as const;

/** Deep types: nuance discrimination and collocation knowledge -- beyond meaning recall
 * (context_blank / definition_to_word, which every sense has by construction). */
export const DEEP_TYPES = [
  'synonym_meaning_discrimination',
  'register_choice_discrimination',
  'impression_choice_discrimination',
  'collocation_discrimination',
  'preposition_blank',
  'error_fix_choice',
  'collocation_recall',
] as const;
export type DeepType = (typeof DEEP_TYPES)[number];

export type IssueKind = 'spoiler' | 'mismatch' | 'broken';
export interface GateIssue {
  senseId: string;
  questionType: string;
  kind: IssueKind;
  detail: string;
  prompt: string;
}

export interface SenseGateResult {
  senseId: string;
  deepTypes: DeepType[];
  questionsChecked: number;
  issues: GateIssue[];
  passed: boolean;
}

export interface WordGateResult {
  headwordId: string;
  spelling: string;
  senses: SenseGateResult[];
  admitted: boolean;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[“”"'.,!?;:]/g, '').replace(/\s+/g, ' ').trim();
}

/** Independent checks on one served question. */
export function checkQuestion(q: GeneratedQuestion, sense: EnrichedSense, forms: readonly string[]): GateIssue[] {
  const issues: GateIssue[] = [];
  const add = (kind: IssueKind, detail: string) => issues.push({ senseId: sense.senseId, questionType: q.questionType, kind, detail, prompt: q.prompt });
  if (q.senseId !== sense.senseId) add('mismatch', `tagged ${q.senseId}`);
  if (promptRevealsAnswer(q, forms)) add('spoiler', `prompt shows the answer "${q.correctAnswer}"`);
  if (q.answerMode === 'multiple_choice') {
    const options = q.options ?? [];
    const correct = options.filter((o) => o.isCorrect);
    const labels = options.map((o) => normalize(o.label));
    if (options.length < 2) add('broken', `${options.length} option(s)`);
    if (correct.length !== 1) add('broken', `${correct.length} correct options`);
    if (new Set(labels).size !== labels.length) add('broken', 'duplicate options');
    if (correct.length === 1 && normalize(correct[0]!.label) !== normalize(q.correctAnswer)) add('broken', 'correctAnswer is not the correct option');
    const right = correct.length === 1 ? normalize(correct[0]!.label) : '';
    // A short answer (a preposition, a single common word) naturally occurs in a sentence; only
    // a multi-word or long correct option found verbatim in the prompt gives the answer away.
    if (right && (right.includes(' ') || right.length >= 6)) {
      const promptText = normalize(q.prompt.replace(/_{2,}/g, ' '));
      if (new RegExp(`(?<![a-z])${right.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`).test(promptText)) add('spoiler', `prompt contains the correct option "${correct[0]!.label}"`);
    }
  }
  return issues;
}

type Generator = (seed: number) => GeneratedQuestion | null;

function generatorsFor(headwordId: string, card: Card, sense: EnrichedSense, getCard: (h: string) => Card | undefined): Array<{ type: DeepType; gen: Generator }> {
  const spelling = card.word.spelling;
  const g = <A extends [string, ...any[]]>(f: (...a: A) => GeneratedQuestion | null) => leakGuarded(f, getCard);
  const syn = g(generateSynonymDiscrimination);
  const reg = g(generateRegisterChoiceQuestion);
  const imp = g(generateImpressionChoiceQuestion);
  const out: Array<{ type: DeepType; gen: Generator }> = [];
  for (const d of sense.synonymDiscriminations) {
    if (d.blankFillTest) out.push({ type: 'synonym_meaning_discrimination', gen: (s) => syn(headwordId, spelling, sense, d, s) });
    if (d.registerChoice) out.push({ type: 'register_choice_discrimination', gen: (s) => reg(headwordId, spelling, sense, d, s) });
    if (d.impressionChoice) out.push({ type: 'impression_choice_discrimination', gen: (s) => imp(headwordId, spelling, sense, d, s) });
  }
  const colloc = g(generateCollocationDiscrimination);
  const prep = g(generatePrepositionBlank);
  const fix = g(generateErrorFixChoice);
  const recall = g(generateSenseCollocationRecall);
  const corpusRecall = g(generateCollocationRecallFromCorpus);
  out.push(
    { type: 'collocation_discrimination', gen: (s) => colloc(headwordId, spelling, sense, card, s) },
    { type: 'preposition_blank', gen: (s) => prep(headwordId, spelling, sense, card, s) },
    { type: 'error_fix_choice', gen: (s) => fix(headwordId, spelling, sense, card, s) },
    { type: 'collocation_recall', gen: (s) => recall(headwordId, spelling, sense, card, s) },
    { type: 'collocation_recall', gen: (s) => corpusRecall(headwordId, spelling, sense, card, s) }
  );
  return out;
}

export function gateSense(headwordId: string, card: Card, sense: EnrichedSense, getCard: (h: string) => Card | undefined): SenseGateResult {
  const forms = targetForms(card);
  const clean = new Set<DeepType>();
  const issues: GateIssue[] = [];
  const seen = new Set<string>();
  let checked = 0;
  for (const { type, gen } of generatorsFor(headwordId, card, sense, getCard)) {
    for (let k = 0; k < QUALITY_GATE_CONFIG.seedsPerGenerator; k++) {
      const q = gen(k * QUALITY_GATE_CONFIG.seedStep + 1);
      if (!q) continue;
      const key = `${q.questionType}|${q.prompt}|${q.correctAnswer}`;
      if (seen.has(key)) continue;
      seen.add(key);
      checked++;
      const found = checkQuestion(q, sense, forms);
      if (found.length === 0) clean.add(type);
      issues.push(...found);
    }
  }
  const deepTypes = DEEP_TYPES.filter((t) => clean.has(t));
  return { senseId: sense.senseId, deepTypes, questionsChecked: checked, issues, passed: deepTypes.length >= QUALITY_GATE_CONFIG.minDeepTypes && issues.length === 0 };
}

export function gateWord(w: WordEnrichment, card: Card, getCard: (h: string) => Card | undefined): WordGateResult {
  const senses = w.coreSenses.map((s) => gateSense(w.headwordId, card, s, getCard));
  return { headwordId: w.headwordId, spelling: w.spelling, senses, admitted: senses.some((s) => s.passed) };
}

export interface GateSummary {
  words: number;
  admittedWords: number;
  senses: number;
  passedSenses: number;
  failedForDeepTypes: number;
  issues: Record<IssueKind, number>;
  deepTypeCoverage: Record<string, number>;
}

export function summarize(results: WordGateResult[]): GateSummary {
  const senses = results.flatMap((r) => r.senses);
  const issues = { spoiler: 0, mismatch: 0, broken: 0 } as Record<IssueKind, number>;
  for (const s of senses) for (const i of s.issues) issues[i.kind]++;
  const coverage: Record<string, number> = {};
  for (const t of DEEP_TYPES) coverage[t] = senses.filter((s) => s.deepTypes.includes(t)).length;
  return {
    words: results.length,
    admittedWords: results.filter((r) => r.admitted).length,
    senses: senses.length,
    passedSenses: senses.filter((s) => s.passed).length,
    failedForDeepTypes: senses.filter((s) => s.deepTypes.length < QUALITY_GATE_CONFIG.minDeepTypes).length,
    issues,
    deepTypeCoverage: coverage,
  };
}
