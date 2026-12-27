/** Stage 14: a sense-matched twin of Stage10's definition_to_word, mirroring
 * senseContextBlank.ts's exact rationale: Stage10's own generateDefinitionToWord deterministically
 * picks `card.senses.find((s) => s.english_definition)` -- the FIRST sense with a definition at
 * all, not necessarily (and often not) any of Stage14's curated coreSenses -- so a word's real
 * core senses could go their entire learning life without ever being credited for
 * direct_retrieval, even after many correct answers, simply because Stage10's pick landed on a
 * different, uncurated sense every time. This generator asks the exact same kind of question
 * (recall the word from its definition) but grounded in the EnrichedSense's OWN sourceDefinition,
 * carrying that sense's REAL senseId, so direct_retrieval becomes genuinely reachable per-sense.
 * Reuses the SAME questionType string ('definition_to_word') deliberately -- it IS a
 * definition-to-word question, just correctly sense-grounded.
 */
import type { GeneratedQuestion } from '../../../stage10/src/types.js';
import type { EnrichedSense } from '../types.js';

/** Some real WordNet glosses self-reference the headword as a lead-in synonym (e.g. address's own
 * sourceDefinition literally starts "address or apply oneself to something...") -- using that
 * text as the prompt would show the answer inside the question itself ("정답 사전 노출을 차단").
 * sourceDefinition is never edited (enrichmentValidator.ts requires it to match the real bundle
 * verbatim), so the fix lives here: prefer the editorially-authored coreGlossShort (verified
 * leak-free across every real sense in the bundle) and only fall back to sourceDefinition when
 * coreGlossShort is unusable, rejecting any candidate that still leaks the answer or one of its
 * known inflected forms. */
function leaksAnswer(text: string, forms: readonly string[]): boolean {
  return forms.some((f) => new RegExp(`\\b${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
}

export function generateSenseDefinitionToWord(
  headwordId: string,
  spelling: string,
  sense: EnrichedSense,
  seed: number,
  knownInflections: string[] = []
): GeneratedQuestion | null {
  const forms = [spelling, ...knownInflections];
  const candidates = [sense.coreGlossShort, sense.sourceDefinition].filter((t): t is string => Boolean(t));
  const definition = candidates.find((t) => !leaksAnswer(t, forms));
  if (!definition) return null;

  const accepted = Array.from(new Set([spelling.toLowerCase(), ...knownInflections.map((w) => w.toLowerCase())]));
  return {
    questionId: `${headwordId.slice(0, 12)}-definition_to_word-${sense.senseId.slice(0, 16)}-${seed}`,
    templateId: 'sense_definition_to_word.v1',
    headwordId,
    senseId: sense.senseId,
    questionType: 'definition_to_word',
    prompt: `다음 정의에 맞는 단어를 입력하세요: "${definition}"`,
    correctAnswer: spelling.toLowerCase(),
    acceptedAnswers: accepted,
    explanation: sense.groundingNotes,
    difficultyIndicators: { senseCount: 1, exampleCount: sense.contextExamples.length, hasCollocationEvidence: sense.naturalCollocations.length > 0 },
    requiredMastery: 'introduced',
    validationStatus: 'ready',
    provenance: { source: ['stage14.enrichment.sourceDefinition'] },
    generationSeed: seed,
    answerMode: 'typed_word',
  };
}
