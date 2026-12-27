/** Stage 14: validates enrichment content against the REAL Stage10 bundle and against the
 * "no ungrounded/formulaic content" requirement. This is intentionally stricter than a basic
 * schema check -- it actively cross-references authored text against real data and flags
 * suspiciously generic/duplicated writing, not just missing fields.
 */
import type { EnrichedSense, WordEnrichment } from './types.js';
import type { Pilot50Bundle } from './pilot50Bundle.js';

export interface ValidationIssue {
  headwordId: string;
  spelling: string;
  senseId: string | null;
  issue: string;
}

const MIN_PROSE_LENGTH = 20;

function nonTrivial(text: string, field: string, headwordId: string, spelling: string, senseId: string, issues: ValidationIssue[]): void {
  if (!text || text.trim().length < MIN_PROSE_LENGTH) {
    issues.push({ headwordId, spelling, senseId, issue: `${field} is missing or too short to be a real explanation (got: "${text}")` });
  }
}

export function validateEnrichment(enrichment: Map<string, WordEnrichment>, bundle: Pilot50Bundle): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const word of enrichment.values()) {
    const card = bundle.cards[word.headwordId];
    if (!card) {
      issues.push({ headwordId: word.headwordId, spelling: word.spelling, senseId: null, issue: `headwordId not found in the real Stage10 bundle at all` });
      continue;
    }
    if (card.word.spelling !== word.spelling) {
      issues.push({ headwordId: word.headwordId, spelling: word.spelling, senseId: null, issue: `spelling mismatch vs real bundle: enrichment says "${word.spelling}", bundle says "${card.word.spelling}"` });
    }
    if (!word.excludedSenseRationale || word.excludedSenseRationale.trim().length < MIN_PROSE_LENGTH) {
      issues.push({ headwordId: word.headwordId, spelling: word.spelling, senseId: null, issue: `excludedSenseRationale missing or too short -- every word must explain why senses were left out, even if the answer is "none were"` });
    }
    if (word.coreSenses.length === 0) {
      issues.push({ headwordId: word.headwordId, spelling: word.spelling, senseId: null, issue: `no core senses enriched at all` });
    }

    const senseById = new Map(card.senses.map((s) => [s.sense_id, s]));
    const seenNuanceTexts = new Set<string>();

    for (const sense of word.coreSenses) {
      validateSense(word, sense, senseById, issues, seenNuanceTexts);
    }
  }

  return issues;
}

function validateSense(
  word: WordEnrichment,
  sense: EnrichedSense,
  senseById: Map<string, { sense_id: string; english_definition: string }>,
  issues: ValidationIssue[],
  seenNuanceTexts: Set<string>
): void {
  const { headwordId, spelling } = word;
  const real = senseById.get(sense.senseId);
  if (!real) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `senseId does not exist in the real Stage10 bundle for this word` });
  } else if (real.english_definition !== sense.sourceDefinition) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `sourceDefinition has drifted from the real bundle -- bundle says "${real.english_definition}", enrichment says "${sense.sourceDefinition}"` });
  }

  nonTrivial(sense.coreGlossShort, 'coreGlossShort', headwordId, spelling, sense.senseId, issues);
  nonTrivial(sense.connotation, 'connotation', headwordId, spelling, sense.senseId, issues);
  nonTrivial(sense.tone, 'tone', headwordId, spelling, sense.senseId, issues);
  nonTrivial(sense.nuance, 'nuance', headwordId, spelling, sense.senseId, issues);
  nonTrivial(sense.groundingNotes, 'groundingNotes', headwordId, spelling, sense.senseId, issues);

  if (!sense.register || sense.register.length === 0) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `register is empty` });
  }
  if (!sense.naturalCollocations || sense.naturalCollocations.length === 0) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `no natural collocations provided` });
  }
  for (const cd of sense.collocationDiscriminations ?? []) {
    const tag = `collocationDiscrimination[${cd.correctPhrase}]`;
    if (!sense.naturalCollocations?.some((nc) => nc.phrase === cd.correctPhrase)) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.correctPhrase does not match any of this sense's own naturalCollocations entries` });
    }
    if (!cd.wrongPhrase || cd.wrongPhrase.trim().length === 0) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.wrongPhrase is empty` });
    } else if (cd.wrongPhrase === cd.correctPhrase) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.wrongPhrase is identical to correctPhrase` });
    }
    nonTrivial(cd.whyWrong, `${tag}.whyWrong`, headwordId, spelling, sense.senseId, issues);
  }
  if (!sense.contextExamples || sense.contextExamples.length === 0) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `no context examples provided` });
  } else {
    for (const example of sense.contextExamples) {
      if (!example.text || example.text.trim().length === 0) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `a context example has empty text` });
      }
      if (!example.note || example.note.trim().length < MIN_PROSE_LENGTH) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `a context example's note is missing/too short -- examples must say WHY they were chosen, not just exist` });
      }
    }
  }

  // Anti-formulaic check: the exact same nuance text must never be reused across different
  // senses -- that would be the "formulaic filling" the task explicitly prohibits.
  if (seenNuanceTexts.has(sense.nuance)) {
    issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `nuance text is IDENTICAL to another sense's nuance text in this word -- looks like copy-pasted filler, not a real per-sense distinction` });
  }
  seenNuanceTexts.add(sense.nuance);

  for (const disc of sense.synonymDiscriminations) {
    const tag = `synonymDiscrimination[${disc.otherSpelling}]`;
    nonTrivial(disc.distinction, `${tag}.distinction`, headwordId, spelling, sense.senseId, issues);
    nonTrivial(disc.sharedMeaning, `${tag}.sharedMeaning`, headwordId, spelling, sense.senseId, issues);
    if (!disc.exampleContrast.target || !disc.exampleContrast.other) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} is missing an example contrast sentence` });
    }

    if (!disc.answerSafety) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} is missing answerSafety -- every discrimination must state whether it is safe as a single-correct-answer question and why` });
      continue;
    }
    nonTrivial(disc.answerSafety.rationale, `${tag}.answerSafety.rationale`, headwordId, spelling, sense.senseId, issues);

    const { basis, isSingleAnswerSafe } = disc.answerSafety;
    // Hard consistency rule, not just a convention: register/frequency and impression-based
    // distinctions can virtually never guarantee the OTHER word is flatly wrong in context --
    // marking them single-answer-safe would reintroduce exactly the multiple-correct-answer risk
    // this task was asked to rule out.
    if ((basis === 'register_or_frequency' || basis === 'speaker_intent_or_impression') && isSingleAnswerSafe) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} claims isSingleAnswerSafe=true with basis='${basis}' -- register/frequency and impression differences do not make the other word wrong, only less typical; this combination is not allowed` });
    }
    if (basis === 'register_or_frequency' && !disc.registerChoice) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} has basis='register_or_frequency' but no registerChoice scenario -- required so a safe register-appropriateness question can be built instead of a blank-fill question` });
    }
    if (basis === 'speaker_intent_or_impression' && !disc.impressionChoice) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} has basis='speaker_intent_or_impression' but no impressionChoice scenario -- required so a safe impression-based question can be built instead of a blank-fill question` });
    }
    if ((basis === 'grammatical_constraint' || basis === 'semantic_incompatibility') && !isSingleAnswerSafe) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} has basis='${basis}' (normally a hard fact) but isSingleAnswerSafe=false -- if the constraint doesn't actually hold here, the basis is probably misclassified` });
    }

    // blankFillTest is the actual quiz-generation source (see generators/synonymDiscrimination.ts)
    // -- required exactly when a single-answer blank-fill question is safe, forbidden otherwise so
    // a register/impression discrimination can never accidentally produce one.
    if (isSingleAnswerSafe && !disc.blankFillTest) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} is isSingleAnswerSafe=true but has no blankFillTest -- a single-answer question cannot actually be generated without one` });
    }
    if (!isSingleAnswerSafe && disc.blankFillTest) {
      issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag} is isSingleAnswerSafe=false but has a blankFillTest anyway -- this would let a single-answer question be generated for a discrimination that isn't actually safe as one` });
    }
    if (disc.blankFillTest) {
      const { sentence, correctSpelling } = disc.blankFillTest;
      if (!sentence.includes('____')) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.blankFillTest.sentence must be authored already blanked (containing "____") -- the generator does not find-and-replace the word itself` });
      }
      if (correctSpelling !== spelling && correctSpelling !== disc.otherSpelling) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.blankFillTest.correctSpelling ('${correctSpelling}') is neither the headword nor the other word -- must be one of the two words actually being discriminated` });
      }
    }

    // "명확한 단일 정답의 3~4지선다로 개선하라": every discrimination that actually produces a
    // question (blankFillTest/registerChoice/impressionChoice present) must carry 1-2 additional,
    // editorially-verified-safe distractors so the generator can build a 3-4-option MCQ instead
    // of a bare 2-option one.
    if (disc.blankFillTest || disc.registerChoice || disc.impressionChoice) {
      const extra = disc.additionalDistractors ?? [];
      if (extra.length < 1 || extra.length > 2) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.additionalDistractors must have 1-2 entries to build a 3-4-option MCQ (got ${extra.length})` });
      }
      const baseWords = new Set([spelling.toLowerCase(), disc.otherSpelling.toLowerCase()]);
      for (const d of extra) {
        if (baseWords.has(d.toLowerCase())) {
          issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.additionalDistractors contains "${d}", which duplicates the target/other word -- a distractor must be a genuinely different word` });
        }
      }
      if (new Set(extra.map((d) => d.toLowerCase())).size !== extra.length) {
        issues.push({ headwordId, spelling, senseId: sense.senseId, issue: `${tag}.additionalDistractors has duplicate entries` });
      }
    }
  }
}
