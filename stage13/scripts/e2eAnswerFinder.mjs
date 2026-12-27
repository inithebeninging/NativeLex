/** E2E helper: the study screen no longer shows the target word above a question whose answer
 * is that word (it gave the answer away), so the test bot finds a typed answer the way a
 * reader of the app's PUBLIC content files could: it matches the question's sentence, phrase
 * or definition against the same card/enrichment JSON the app serves from public/data, and
 * answers with the word (form) whose content contains it. No hidden app state is read. Returns
 * null when nothing matches; the caller then submits a placeholder (a wrong answer). */
import { readFileSync, readdirSync } from 'node:fs';

const PUBLIC = new URL('../public/data/', import.meta.url);

function normalize(text) {
  return String(text).toLowerCase().replace(/[“”"']/g, '').replace(/\s+/g, ' ').replace(/[\s.!?,;:]+$/, '').trim();
}

function loadWords() {
  const cards = {};
  for (const file of readdirSync(new URL('pilot50/', PUBLIC)).filter((f) => /^chapter-\d+\.json$/.test(f))) {
    Object.assign(cards, JSON.parse(readFileSync(new URL(`pilot50/${file}`, PUBLIC), 'utf8')).cards);
  }
  const enrichment = JSON.parse(readFileSync(new URL('enrichment/enrichment.json', PUBLIC), 'utf8'));
  return Object.entries(cards).map(([headwordId, card]) => {
    const e = enrichment[headwordId];
    const texts = [
      ...card.usage.examples.map((x) => x.text),
      ...card.senses.map((s) => s.english_definition),
      ...(card.usage.chunks ?? []).map((c) => c.phrase),
      ...(card.usage.collocations ?? []).map((c) => `${c.head} ${c.dependent}`),
      ...(e?.coreSenses ?? []).flatMap((s) => [s.coreGlossShort, s.sourceDefinition, ...s.contextExamples.map((x) => x.text), ...s.naturalCollocations.map((c) => c.phrase)]),
    ].filter(Boolean).map(normalize);
    const forms = [card.word.spelling, ...card.word.inflections_and_derivatives.map((i) => i.spelling)];
    return { spelling: card.word.spelling, forms, texts };
  });
}

let words = null;

export function findTypedAnswer(prompt) {
  words ??= loadWords();
  const quoted = prompt.match(/"([^"]+)"/)?.[1];
  const content = normalize(quoted ?? prompt);
  if (content.length < 3) return null;
  const hasBlank = /_{2,}/.test(content);
  for (const word of words) {
    if (!hasBlank) {
      if (word.texts.some((t) => t === content || t.includes(content))) return word.spelling;
      continue;
    }
    for (const form of word.forms) {
      const filled = normalize(content.replace(/_{2,}/, form));
      if (word.texts.some((t) => t === filled || t.includes(filled))) return form;
    }
  }
  return null;
}
