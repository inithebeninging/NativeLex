/** Type 12: listen (TTS) to a real example sentence and type what you heard. No audio is
 * pre-generated or stored -- the runtime calls the browser TTS interface at play time. Free
 * typed input is hard to auto-grade reliably, so this defaults to self_assessment answer mode
 * unless the sentence is short enough for a stricter typed comparison. */
import type { Card, GeneratedQuestion } from '../types.js';
import { difficultyIndicators, makeQuestionId } from './common.js';

export function generateListeningDictation(card: Card, seed: number): GeneratedQuestion | null {
  const example = card.usage.examples.find((e) => e.text);
  if (!example || !example.text || !card.word.us_pronunciation_arpabet) return null;

  const wordCount = example.text.trim().split(/\s+/).length;
  const answerMode = wordCount <= 8 ? 'typed_multi_word' : 'self_assessment';
  return {
    questionId: makeQuestionId(card.word.headword_id, 'listening_dictation', seed),
    templateId: 'listening_dictation.v1',
    headwordId: card.word.headword_id,
    senseId: 'candidate',
    questionType: 'listening_dictation',
    prompt: '[TTS 재생] 들은 문장을 받아쓰세요.',
    correctAnswer: example.text,
    acceptedAnswers: [example.text],
    sentenceId: example.sentence_id,
    explanation: answerMode === 'self_assessment' ? '문장이 길어 자기평가 방식으로 진행합니다.' : undefined,
    difficultyIndicators: difficultyIndicators(card),
    requiredMastery: 'recall_ready',
    validationStatus: answerMode === 'self_assessment' ? 'self_assessment_mode' : 'ready',
    provenance: { source: ['stage7.selected_examples_public', 'browser TTS (런타임)'] },
    generationSeed: seed,
    answerMode,
  };
}
