import type { Card, DataBundle, GeneratedQuestion, QuestionType } from '../types.js';
import { generateWordToDefinition } from './wordToDefinition.js';
import { generateDefinitionToWord } from './definitionToWord.js';
import { generateWordToKoreanGloss } from './wordToKoreanGloss.js';
import { generateListeningWordChoice } from './listeningWordChoice.js';
import { generateSpellingConfusion } from './spellingConfusion.js';
import { generateContextMeaningChoice } from './contextMeaningChoice.js';
import { generateContextBlank } from './contextBlank.js';
import { generateInflectionBlank } from './inflectionBlank.js';
import { generateCollocationChoice } from './collocationChoice.js';
import { generateChunkBlank } from './chunkBlank.js';
import { generateSentenceReassembly } from './sentenceReassembly.js';
import { generateListeningDictation } from './listeningDictation.js';
import { promptRevealsAnswer, targetForms } from './answerLeak.js';

export type Generator = (bundle: DataBundle, card: Card, seed: number) => GeneratedQuestion | null;

/** Every generator's output passes the same answer-leak check (see answerLeak.ts): a question
 * that would show its own answer before it is answered is not produced at all. */
function leakChecked(generate: Generator): Generator {
  return (bundle, card, seed) => {
    const q = generate(bundle, card, seed);
    return q && promptRevealsAnswer(q, targetForms(card)) ? null : q;
  };
}

const RAW_GENERATORS: Record<QuestionType, Generator> = {
  word_to_definition: (b, c, s) => generateWordToDefinition(b, c, s),
  definition_to_word: (_b, c, s) => generateDefinitionToWord(_b, c, s),
  word_to_korean_gloss: (b, c, s) => generateWordToKoreanGloss(b, c, s),
  listening_word_choice: (b, c, s) => generateListeningWordChoice(b, c, s),
  spelling_confusion: (b, c, s) => generateSpellingConfusion(b, c, s),
  context_meaning_choice: (b, c, s) => generateContextMeaningChoice(b, c, s),
  context_blank: (_b, c, s) => generateContextBlank(c, s),
  inflection_blank: (_b, c, s) => generateInflectionBlank(c, s),
  collocation_choice: (b, c, s) => generateCollocationChoice(b, c, s),
  chunk_blank: (_b, c, s) => generateChunkBlank(c, s),
  sentence_reassembly: (_b, c, s) => generateSentenceReassembly(c, s),
  listening_dictation: (_b, c, s) => generateListeningDictation(c, s),
};

export const GENERATORS: Record<QuestionType, Generator> = Object.fromEntries(
  Object.entries(RAW_GENERATORS).map(([type, generate]) => [type, leakChecked(generate)])
) as Record<QuestionType, Generator>;
