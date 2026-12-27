import type { Card, DataBundle, GeneratedQuestion, QuestionType } from '../types.js';
import { mulberry32, shuffle, stableHashToInt } from '../rng.js';

export function makeQuestionId(headwordId: string, type: QuestionType, seed: number): string {
  return `${headwordId.slice(0, 12)}-${type}-${seed}`;
}

export function difficultyIndicators(card: Card) {
  return {
    senseCount: card.senses.length,
    exampleCount: card.usage.examples.length,
    hasCollocationEvidence: card.usage.collocations.length > 0,
  };
}

export function seededRand(headwordId: string, type: QuestionType, seed: number) {
  return mulberry32((stableHashToInt(headwordId + type) ^ seed) >>> 0);
}

export function buildMcqOptions(
  correctLabel: string,
  wrongLabels: string[],
  rand: () => number,
  maxOptions = 4
): { options: GeneratedQuestion['options']; correctAnswer: string } {
  const wrongDeduped = Array.from(new Set(wrongLabels)).filter((w) => w !== correctLabel);
  const chosenWrong = shuffle(wrongDeduped, rand).slice(0, Math.max(0, maxOptions - 1));
  const all = shuffle(
    [
      { id: 'correct', label: correctLabel, isCorrect: true },
      ...chosenWrong.map((w, i) => ({ id: `wrong${i}`, label: w, isCorrect: false })),
    ],
    rand
  );
  return { options: all, correctAnswer: correctLabel };
}

export const ALL_QUESTION_TYPES: QuestionType[] = [
  'word_to_definition',
  'definition_to_word',
  'word_to_korean_gloss',
  'listening_word_choice',
  'spelling_confusion',
  'context_meaning_choice',
  'context_blank',
  'inflection_blank',
  'collocation_choice',
  'chunk_blank',
  'sentence_reassembly',
  'listening_dictation',
];
