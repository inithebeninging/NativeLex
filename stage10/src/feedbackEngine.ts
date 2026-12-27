/** Stage 10 section 8: short, rule-based feedback. Not every question needs a detailed
 * explanation -- the default feedback is always just {userAnswer, correctAnswer, definition,
 * pos, one example}. Detailed nuance is layered in ONLY when the card actually has it
 * (never fabricated). A corpus non-occurrence is never phrased as "incorrect English". */
import type { Card, GeneratedQuestion } from './types.js';
import type { EvaluationResult } from './answerEvaluator.js';

export interface Feedback {
  correct: boolean;
  userAnswer: string;
  correctAnswer: string;
  englishDefinition: string | null;
  pos: string | null;
  exampleSentence: string | null;
  note: string | null;
}

export function buildFeedback(question: GeneratedQuestion, card: Card, result: EvaluationResult): Feedback {
  const sense = card.senses.find((s) => s.sense_id === question.senseId) ?? card.senses[0] ?? null;
  const example = card.usage.examples.find((e) => e.text)?.text ?? null;

  let note: string | null = null;
  if (result.typoOnly) {
    note = '철자가 거의 정답과 같습니다 (단순 오타로 판단) -- 다른 단어를 고른 것은 아닙니다.';
  } else if (!result.correct && question.explanation) {
    note = question.explanation;
  } else if (!result.correct) {
    note = '검증된 데이터 기준으로는 틀린 답입니다. 코퍼스에서 관측되지 않았다고 해서 틀린 영어라고 단정하지는 않습니다.';
  }

  return {
    correct: result.correct,
    userAnswer: result.normalizedUser,
    correctAnswer: question.correctAnswer,
    englishDefinition: sense?.english_definition ?? null,
    pos: sense?.pos ?? card.word.pos_list[0] ?? null,
    exampleSentence: example,
    note,
  };
}
