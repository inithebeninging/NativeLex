/** Two checks every served question passes, shared by Stage13's lesson code and the Stage14
 * simulation so both serve the same questions:
 *
 * 1. Answer leak (answerLeak.ts): a question that shows its own answer before it is answered is
 *    dropped. Stage10's GENERATORS already apply it; `leakGuarded` applies it to Stage14's own
 *    generators.
 * 2. Core-sense link: for a word with curated core senses, a question must teach one of THOSE
 *    senses. Stage10's generic generators tag most questions 'candidate' (no sense) and draw
 *    from word-level corpus examples, which mixes in senses the learner was never taught
 *    ("This letter has the wrong ____." for address = deal with; "Roman ____" for coin =
 *    invent). Such a question is kept only when its own content can be matched to a core sense
 *    (its sentence is one of that sense's examples, or its phrase is one of that sense's
 *    collocations or appears in its examples); it is then tagged with that sense. A question
 *    already tagged with a non-core sense is dropped. Words without curated senses are left as
 *    they are -- there is nothing to check them against.
 *    A multiple-choice question whose wrong options are the word's OWN other definitions is
 *    also dropped: those options are other true meanings of the same word, so the question
 *    mixes senses and can have more than one defensible answer.
 */
import type { Card, GeneratedQuestion } from '../../../stage10/src/types.js';
import { promptRevealsAnswer, targetForms } from '../../../stage10/src/generators/answerLeak.js';
import type { EnrichedSense, WordEnrichment } from '../types.js';

export function leakGuarded<A extends [string, ...any[]]>(
  generate: (...args: A) => GeneratedQuestion | null,
  getCard: (headwordId: string) => Card | undefined
): (...args: A) => GeneratedQuestion | null {
  return (...args: A) => {
    const q = generate(...args);
    if (!q) return null;
    const card = getCard(args[0]);
    const forms = card ? targetForms(card) : [String(args[1]).toLowerCase()];
    return promptRevealsAnswer(q, forms) ? null : q;
  };
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[“”"']/g, '').replace(/\s+/g, ' ').replace(/[\s.!?,;:]+$/, '').trim();
}

/** The text a Stage10 question is built on, with its blank filled back in: a whole sentence
 * (sentence-based types) or a short phrase (chunk/collocation types). Null for types whose
 * content is not a sentence or phrase. */
function filledContent(q: GeneratedQuestion): { text: string; isPhrase: boolean } | null {
  const answer = q.correctAnswer ?? '';
  const quoted = q.prompt.match(/"([^"]+)"/)?.[1];
  switch (q.questionType) {
    case 'context_blank':
      return { text: q.prompt.replace(/_{2,}/, answer), isPhrase: false };
    case 'inflection_blank':
      return quoted ? { text: quoted.replace(/_{2,}/, answer), isPhrase: false } : null;
    case 'sentence_reassembly':
    case 'listening_dictation':
      return { text: answer, isPhrase: false };
    case 'chunk_blank':
    case 'collocation_choice':
      return quoted ? { text: quoted.replace(/_{2,}/, answer), isPhrase: true } : null;
    default:
      return null;
  }
}

/** Words too common to tie a phrase to one sense: "the ____" or "to ____" fits almost any
 * word, so such a phrase cannot show which sense it is about. */
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'by', 'with', 'from', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'it', 'this', 'that', 'his', 'her', 'their', 'my', 'your', 'our', 'its', 'not', 'no', 'so', 'as', 'up', 'out']);

function hasContentWordBesidesBlank(phraseWithBlank: string): boolean {
  return phraseWithBlank
    .toLowerCase()
    .replace(/_{2,}/g, ' ')
    .split(/[^a-z'-]+/)
    .some((w) => w.length > 0 && !FUNCTION_WORDS.has(w));
}

function senseMatches(sense: EnrichedSense, content: { text: string; isPhrase: boolean }): boolean {
  const target = normalize(content.text);
  if (target.length === 0) return false;
  const examples = sense.contextExamples.map((e) => normalize(e.text));
  if (!content.isPhrase) return examples.includes(target);
  return sense.naturalCollocations.some((c) => normalize(c.phrase) === target) || examples.some((e) => e.includes(target));
}

function offersOwnOtherDefinitions(q: GeneratedQuestion, card: Card | undefined): boolean {
  if (!card || !q.options) return false;
  const ownDefinitions = new Set(card.senses.map((s) => normalize(s.english_definition ?? '')).filter((d) => d.length > 0));
  return q.options.some((o) => !o.isCorrect && ownDefinitions.has(normalize(o.label)));
}

export function linkToCoreSense(q: GeneratedQuestion, enrichment: WordEnrichment | undefined, card?: Card): GeneratedQuestion | null {
  const senses = enrichment?.coreSenses ?? [];
  if (senses.length === 0) return q;
  if (offersOwnOtherDefinitions(q, card)) return null;
  if (senses.some((s) => s.senseId === q.senseId)) return q;
  if (q.senseId !== 'candidate') return null;
  const content = filledContent(q);
  if (!content) return null;
  if (content.isPhrase && !hasContentWordBesidesBlank(q.prompt.match(/"([^"]+)"/)?.[1] ?? '')) return null;
  const sense = senses.find((s) => senseMatches(s, content));
  return sense ? { ...q, senseId: sense.senseId } : null;
}
