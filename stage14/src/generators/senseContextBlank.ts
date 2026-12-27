/** Stage 14: a sense-matched twin of Stage10's context_blank -- blanks the target word inside
 * one of the EnrichedSense's OWN real contextExamples (authored to match THIS specific sense),
 * carrying the REAL target senseId instead of Stage10's word-level 'candidate' placeholder.
 *
 * This is what makes "심화 2종" (2 distinct deepening types for the SAME sense) reachable at all:
 * Stage10's own context_blank generator always tags senseId='candidate' regardless of which
 * sense its (word-level) example pool happens to illustrate, so under the "의미 간 ... 교차 인정을
 * 금지" rule (no cross-sense crediting -- see mastery/graduation.ts) it could never combine with
 * a sense-specific discrimination type toward the same sense's 2-type requirement. Reuses the
 * SAME questionType string ('context_blank') deliberately -- it IS a context-blank question, just
 * correctly sense-grounded, so it plugs into the existing deepeningTypes config set unchanged.
 */
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import type { EnrichedSense } from '../types.js';

function findWordSpan(text: string, forms: string[]): { form: string; start: number; end: number } | null {
  for (const form of forms) {
    const re = new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const m = re.exec(text);
    if (m) return { form: m[0], start: m.index, end: m.index + m[0].length };
  }
  return null;
}

export function generateSenseContextBlank(headwordId: string, spelling: string, sense: EnrichedSense, seed: number, knownInflections: string[] = []): GeneratedQuestion | null {
  const forms = [spelling, ...knownInflections];
  for (const example of sense.contextExamples) {
    const span = findWordSpan(example.text, forms);
    if (!span) continue;
    const blanked = example.text.slice(0, span.start) + '____' + example.text.slice(span.end);
    return {
      questionId: `${headwordId.slice(0, 12)}-context_blank-${sense.senseId.slice(0, 16)}-${seed}`,
      templateId: 'sense_context_blank.v1',
      headwordId,
      senseId: sense.senseId,
      questionType: 'context_blank',
      prompt: blanked,
      correctAnswer: span.form.toLowerCase(),
      acceptedAnswers: Array.from(new Set([span.form.toLowerCase(), spelling.toLowerCase()])),
      explanation: example.note || sense.groundingNotes,
      difficultyIndicators: { senseCount: 1, exampleCount: sense.contextExamples.length, hasCollocationEvidence: sense.naturalCollocations.length > 0 },
      requiredMastery: 'recall_ready',
      validationStatus: 'ready',
      provenance: { source: ['stage14.enrichment.contextExamples'] },
      generationSeed: seed,
      answerMode: 'typed_word',
    };
  }
  return null;
}
