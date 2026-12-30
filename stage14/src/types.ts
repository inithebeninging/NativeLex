/** Stage 14: types for the sense-enrichment layer. This is new content ON TOP OF Stage9's cards
 * (register/connotation/nuance fields exist on CardSense but are empty for all of Pilot50 --
 * confirmed by audit: 0 of ~1050 senses have any of these fields populated). Stage9/10 data
 * files are never modified; this is a separate, additive dataset keyed by headwordId.
 *
 * Hard rule (user-specified): no ungrounded explanations, no formulaic filler. Not every
 * WordNet/Wiktionary sense gets enriched -- Pilot50 words range from 1 sense (albeit) to 110
 * (light); enriching all of them would force either skipping real care or inventing distinctions
 * for senses no general learner needs (e.g. "arrest" sense 13: "a scurfiness of the back part of
 * the hind leg of a horse"). Each word's enrichment explicitly names which senses were chosen as
 * "core" and WHY the rest were excluded, rather than silently enriching only some senses with no
 * explanation.
 */

/** The 6 register tags (see scripts/normalize_register.py for how older tags were mapped). */
export type Register = 'neutral' | 'formal' | 'informal' | 'official' | 'academic' | 'literature';

export type CefrLevel = 'B2' | 'C1' | 'C2';

export interface ContextExample {
  text: string;
  /** Why this example was chosen / what it demonstrates -- required, not decorative. */
  note: string;
  /** 'corpus' if adapted from an existing Stage7 example sentence already in the bundle,
   * 'editorial' if newly written for this enrichment pass. Never silently blurs the two. */
  source: 'corpus' | 'editorial';
}

/** What KIND of fact actually distinguishes the two words in a given contrast -- this determines
 * whether a strict "only one correct answer" quiz question can honestly be built from it.
 * - grammatical_constraint: the other word is simply ungrammatical in this exact frame (a hard
 *   fact, checkable, safe for a single-answer question).
 * - semantic_incompatibility: the other word's meaning genuinely clashes with the context (not
 *   just less common) -- also safe.
 * - register_or_frequency: both words are grammatically and semantically fine here; the only
 *   difference is formality/commonality. NOT safe for "which one is correct" framing -- a
 *   register-appropriateness framing must be used instead (see generators).
 * - speaker_intent_or_impression: both words are "correct" in the sense of fitting the slot; the
 *   real test is which impression/intent the speaker is signaling. Also not a hard-correctness
 *   fact -- needs an impression-choice framing, not a fill-the-blank framing.
 */
export type DiscriminationBasis = 'grammatical_constraint' | 'semantic_incompatibility' | 'register_or_frequency' | 'speaker_intent_or_impression';

export interface AnswerSafetyAssessment {
  basis: DiscriminationBasis;
  /** Must be false whenever basis is register_or_frequency or speaker_intent_or_impression --
   * enforced by the validator, not just a convention. */
  isSingleAnswerSafe: boolean;
  /** Names the ACTUAL constraint (what makes the other word wrong) when safe=true, or honestly
   * states that both words are acceptable here and only differ in register/impression when
   * safe=false. Never silently asserts safety without a checkable reason. */
  rationale: string;
}

export interface SynonymDiscrimination {
  otherSpelling: string;
  /** The real headwordId if the other word is also in the Pilot50 pool, else null. */
  otherHeadwordId: string | null;
  sharedMeaning: string;
  /** The actual, specific distinction -- register/frequency/connotation/collocation/grammar --
   * never a generic "these words are similar but slightly different" placeholder. */
  distinction: string;
  /** Two illustrative sentences for TEACHING display -- each shows its own word used well.
   * NOT necessarily the source for the blank-fill quiz question (see blankFillTest below) --
   * kept separate because the word that is actually, safely, uniquely correct in a contrastive
   * blank is not always the headword itself. E.g. for albeit/although, "although" can do
   * everything "albeit" can plus more, so the only grammatically bulletproof single-answer
   * sentence has "although" as the correct answer, not the headword "albeit". */
  exampleContrast: { target: string; other: string };
  answerSafety: AnswerSafetyAssessment;
  /** Required when answerSafety.basis is grammatical_constraint or semantic_incompatibility --
   * the actual blank-fill quiz sentence plus which spelling (target's or other's) is correct in
   * it. Kept separate from exampleContrast because that correct spelling is not always the
   * headword. */
  blankFillTest?: { sentence: string; correctSpelling: string };
  /** Required when answerSafety.basis === 'register_or_frequency'. */
  registerChoice?: RegisterChoiceScenario;
  /** Required when answerSafety.basis === 'speaker_intent_or_impression'. */
  impressionChoice?: ImpressionChoiceScenario;
  /** "기존 55개 변별 문항을 전수 검증하고 명확한 단일 정답의 3~4지선다로 개선하라": 1-2 additional
   * real words, editorially chosen per-discrimination, that are unambiguously wrong for this
   * specific sentence/scenario (never a second plausible-correct option) -- extends the base
   * {target, other} pair to a 3-4-option MCQ. Required whenever a question would actually be
   * generated (i.e. whenever blankFillTest/registerChoice/impressionChoice is present); never
   * drawn from an auto-extracted synonym/distractor pool, since those are not individually
   * verified for single-answer safety against this specific context. */
  additionalDistractors?: string[];
}

/** A described scenario/register and which of the two words actually fits it -- used when
 * answerSafety.basis is register_or_frequency. Safe as a single-answer question because the
 * question is "which word suits THIS register", not "which word grammatically completes THIS
 * sentence" (where both often qualify). */
export interface RegisterChoiceScenario {
  scenarioDescription: string;
  correctSpelling: string;
  whyCorrect: string;
}

/** A described communicative intent/impression and which word actually conveys it -- used when
 * answerSafety.basis is speaker_intent_or_impression. */
export interface ImpressionChoiceScenario {
  impressionDescription: string;
  correctSpelling: string;
  whyCorrect: string;
}

export type NuanceIntensity = 1 | 2 | 3 | 4 | 5;
export const NUANCE_TONES = ['neutral', 'formal', 'informal', 'positive', 'negative', 'offensive'] as const;
export type NuanceTone = (typeof NUANCE_TONES)[number];

export interface EnrichedSense {
  senseId: string;
  pos: string | null;
  /** Copied verbatim from Stage9's english_definition for traceability -- never altered. */
  sourceDefinition: string;
  coreGlossShort: string;
  register: Register[];
  /** CEFR level of this sense, B2..C2 (scripts/tag_levels.py: cefrpy + corpus frequency, an
   * advanced sense of a polysemous word one level above its basic sense). Display only: lesson
   * order and scheduling do not read it. */
  level?: CefrLevel;
  /** Level third by sense frequency: B2_1 (most frequent B2) ... C2_3 (scripts/tag_levels.py). */
  tier?: `${CefrLevel}_${1 | 2 | 3}`;
  levelEvidence?: {
    cefrpy: string | null;
    cefrpySource: 'pos' | 'average' | null;
    corpusPerMillion: number;
    frequencyBand: CefrLevel;
    levelBeforePolysemy: CefrLevel;
    basicSenseId: string;
    basicSenseEvidence: 'general' | 'all' | 'first_taught_sense';
    rule: 'basic_sense' | 'advanced_sense_plus_one';
    senseFrequencyPerMillion?: number;
  };
  connotation: string;
  tone: string;
  nuance: string;
  /** Optional synonym-intensity data, merged in from data/nuance/nuance_scales.json
   * (src/nuance/nuanceScale.ts). Absent for most senses; the UI then shows nothing extra. */
  nuanceGroup?: string;
  /** How strong this word is within its nuanceGroup, 1 (mild) .. 5 (strongest). */
  intensity?: NuanceIntensity;
  /** Colour-coded nuance type (register or tone). Named nuanceTone because `tone` above is
   * already the free-text usage note. */
  nuanceTone?: NuanceTone;
  /** Other words of the same nuanceGroup to compare against (spellings). */
  compareWith?: string[];
  /** Natural collocations for THIS sense specifically. May overlap with Stage7's word-level
   * usage.collocations when those are good and relevant; may add editorially-supplied ones when
   * the corpus had none (e.g. "albeit" has 0 collocations in Stage7 data) -- each entry says
   * which. */
  naturalCollocations: Array<{ phrase: string; source: 'corpus' | 'editorial' }>;
  contextExamples: ContextExample[];
  synonymDiscriminations: SynonymDiscrimination[];
  /** Optional: a genuinely WRONG (ungrammatical/incorrect for this exact sense), not just a
   * different-but-also-valid, partner for one of this sense's own `naturalCollocations` entries
   * -- e.g. a verb/adjective's correct preposition ("lead to") vs an ungrammatical one ("lead
   * for"). Deliberately scoped to patterns with one unambiguously correct answer (see
   * generators/collocationDiscrimination.ts's header) rather than authored for every
   * collocation, since most noun/adjective collocations don't have a safely "only one right
   * answer" wrong partner without risking a real multi-correct-answer question. Absent/empty is
   * normal, not a content gap. */
  collocationDiscriminations?: Array<{ correctPhrase: string; wrongPhrase: string; whyWrong: string }>;
  /** What this enrichment is actually grounded in -- WordNet gloss, corpus examples present in
   * the bundle, or well-established general-English usage knowledge. Required field, not a
   * disclaimer afterthought. */
  groundingNotes: string;
}

export interface WordEnrichment {
  headwordId: string;
  spelling: string;
  totalSensesInSource: number;
  coreSenses: EnrichedSense[];
  /** Mandatory: explains why totalSensesInSource - coreSenses.length senses were left out. */
  excludedSenseRationale: string;
  enrichedAtUtc: string;
  /** Always 'editorial_authored' for this pass -- distinguishes from any future corpus-verified
   * or user-validated upgrade path. */
  confidence: 'editorial_authored';
}
