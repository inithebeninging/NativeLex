#!/usr/bin/env python3
"""Stage 14: build the "1-minute phrase of the day" set, separate from the regular lessons.

Sources (NativeLex_Lists, downloaded):
  - PHRASE List (Martinez & Schmitt 2012): the existing set, all 506 rows kept. Example
    sentences come from the list itself (data_engine/output/phrase_list.jsonl).
  - AFL, Academic Formulas List (Simpson-Vlach & Ellis 2010): 607 new rows. Removed:
      * overlap with PHRASE: the same phrase once PHRASE's optional parts "(of)", alternatives
        "is/are" and meaning notes "('cause')" are expanded, also ignoring a leading/trailing
        article or conjunction;
      * core formulas the authors gave a negative teaching-worth score (FTW < 0);
      * fillers, place names and dangling fragments ("blah blah blah", "in ann arbor",
        "out that the");
      * a formula that is another kept formula plus a trailing article ("on the other hand the"),
        or any piece of a longer kept formula or PHRASE entry ("the other hand" inside "on the
        other hand", "to figure out" inside "trying to figure out") -- the longer one stays;
      * formulas with no real example sentence in the local corpus.
    Example sentences: Tatoeba first (CC BY 2.0 FR, attributed), else Project Gutenberg (public
    domain in the US), 4-22 words, the formula as whole words. A PHRASE row the list gives no
    example for gets one the same way.

Register (one of the 6 app tags):
  PHRASE: from its genre stars (spoken / general writing / academic writing): the genre that is
    strictly highest -> informal / formal / academic; a tie -> neutral.
  AFL: written and core formulas -> academic; spoken formulas (lecture talk) -> informal.

English definitions: English Wiktionary (CC BY-SA 4.0, via the local kaikki.org extract in
stage5b/dictionary_sources), looked up in this order and the first hit wins:
  1. the phrase itself, each concrete form ("a bit (of)" -> "a bit of", "a bit");
  2. the phrase without a leading "be" or a trailing preposition ("take part in" -> "take part");
  3. for "word + preposition" ("fond of"), a sense of the word that Wiktionary marks as used
     with that preposition ("[with of]", "(for)", "followed by of") -- never a sense whose gloss
     only happens to contain the word ("touch of" is not "touch": to make physical contact).
  Within an entry the sense is the first one that is not obsolete/archaic/rare/slang; senses
  with a subject label such as (law) come last. A pointer ("Standard spelling of in favor",
  "Synonym of as far as (“...”)") is followed: the quoted meaning if given, else the target
  entry. When the list gives a meaning note ("up to ('maximum')"), only a sense whose gloss
  contains the note counts -- otherwise no definition, since the plain first sense would
  describe another meaning. No hit: the editorial definition from
  data/automation/phrases_editorial_definitions.json (keyed by phrase id, one line of 12 words
  or fewer; AFL formulas describe their function), definitionSource "editorial".

    python3 build_phrases_daily.py
"""
import csv
import gzip
import hashlib
import itertools
import json
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LISTS = ROOT / 'NativeLex_Lists'
PHRASE_JSONL = ROOT / 'data_engine/output/phrase_list.jsonl'
CORPUS = ROOT / 'stage6b/output/corpus_expansion.sqlite'
OUT = ROOT / 'stage14/data/phrases/phrases_daily.json'
EDITORIAL_DEFINITIONS = ROOT / 'stage14/data/automation/phrases_editorial_definitions.json'
KAIKKI = ROOT / 'stage5b/dictionary_sources/kaikki.org-dictionary-English.jsonl.gz'
PREPOSITIONS = {'of', 'to', 'in', 'on', 'with', 'for', 'about', 'at', 'from', 'by', 'into', 'out', 'up'}
SKIP_SENSE_TAGS = {'obsolete', 'archaic', 'rare', 'slang', 'vulgar', 'dated', 'nonstandard', 'misspelling', 'form-of', 'alt-of', 'humorous', 'derogatory', 'offensive', 'dialectal'}

EDGE_WORDS = {'the', 'a', 'an', 'and', 'but', 'or', 'of', 'is', 'are', 'which', 'if', 'very'}
LEADING_FRAGMENT = {'and', 'but', 'or', 'is', 'are', 'of', 'which'}
TRAILING_FRAGMENT = {'the', 'a', 'an', 'and', 'but', 'or', 'is', 'are', 'if', 'very'}
ARTICLES = {'the', 'a', 'an'}
FILLER_OR_PLACE = re.compile(r'\b(blah|um|uh|michigan|ann arbor|gonna be able)\b|\bno no\b')
QUOTES = str.maketrans({'‘': "'", '’': "'", '“': '"', '”': '"'})


def tokens(text):
    return re.findall(r"[a-z]+(?:'[a-z]+)?", text.lower().translate(QUOTES))


def split_note(expression):
    """'LEAD TO (\\'CAUSE\\')' -> ('lead to', 'cause'); keeps optional parts like '(be) likely to'."""
    e = expression.translate(QUOTES).strip()
    note = None
    m = re.search(r"\s*\(([^()]*)\)\s*$", e)
    if m and (m.group(1).startswith("'") or m.group(1).lower() in {'future', 'past', 'adv.', 'anaphor', '+np', 'trans', 'rephrasing', 'maximum', 'until', 'decisions', 'accustomed'}):
        note = m.group(1).strip("'").replace("'/'", ' / ').replace("'", '').lower()
        e = e[:m.start()]
    display = e.lower().replace(" i'm", " I'm")
    if display.startswith("i'm"):
        display = 'I' + display[1:]
    return display.strip(), note


def variants(display):
    """Every concrete phrase a PHRASE entry stands for, as token tuples."""
    parts = re.split(r'(\([^()]*\))', display)
    options = []
    for p in parts:
        if p.startswith('('):
            inner = p[1:-1]
            options.append(['', inner])
        elif p:
            options.append([p])
    out = set()
    for combo in itertools.product(*options):
        text = ''.join(combo)
        # 'a(n)' -> 'a' / 'an' handled above; now word alternatives 'is/are'
        words = text.split()
        alts = [w.split('/') for w in words]
        for pick in itertools.product(*alts):
            t = tuple(tokens(' '.join(pick)))
            if t:
                out.add(t)
    return out


def strip_edges(t):
    t = list(t)
    while t and t[0] in EDGE_WORDS:
        t.pop(0)
    while t and t[-1] in EDGE_WORDS:
        t.pop()
    return tuple(t)


def contains(longer, shorter):
    """True if `shorter` is a contiguous piece of the strictly longer token tuple `longer`."""
    n = len(shorter)
    return len(longer) > n and any(longer[i:i + n] == shorter for i in range(len(longer) - n + 1))


def lookup_keys(expression):
    """[(key, preposition or None)] in lookup order (see the module docstring)."""
    forms = sorted({' '.join(v) for v in variants(expression)}, key=len, reverse=True)
    keys = [(f, None) for f in forms]
    for f in forms:
        t = f.split()
        if len(t) > 1 and t[0] == 'be':
            keys.append((' '.join(t[1:]), None))
        if len(t) > 2 and t[-1] in PREPOSITIONS:
            keys.append((' '.join(t[:-1]), None))
    for f in forms:
        t = f.split()
        if len(t) == 2 and t[1] in PREPOSITIONS:
            keys.append((t[0], t[1]))
    seen, out = set(), []
    for k in keys:
        if k not in seen:
            seen.add(k)
            out.append(k)
    return out


POINTER = re.compile(r"^(?:standard |alternative |british |american |nonstandard )?(?:spelling|form) of (.+?)\.?$|^synonym of (.+?)\.?$", re.I)
QUOTED = re.compile(r"“([^”]+)”")


def usable_senses(entry):
    """(gloss, raw gloss, pointer target or None), subject-labelled senses ((law) ...) last."""
    plain, labelled = [], []
    for sense in entry.get('senses', []):
        if SKIP_SENSE_TAGS & set(sense.get('tags', [])):
            continue
        glosses = sense.get('glosses') or []
        if not glosses:
            continue
        g = glosses[-1].strip()
        raw = ' '.join(sense.get('raw_glosses') or [g])
        if g.lower().startswith(('used other than figuratively', 'see ', 'abbreviation of', 'initialism of', 'acronym of')):
            continue
        target = None
        m = POINTER.match(g)
        if m:
            quoted = QUOTED.search(g)
            if quoted:
                g = quoted.group(1)
            else:
                target = re.sub(r'\s*\(.*$', '', (m.group(1) or m.group(2))).strip().lower().translate(QUOTES)
        (labelled if sense.get('topics') else plain).append((g, raw, target))
    return plain + labelled


def marks_preposition(raw, prep):
    """True if Wiktionary marks the sense as used with `prep`: "[with of]", "(for)", "followed by of"."""
    return re.search(rf'(?:with|followed by|construed with|\+)\s*["“]?{prep}\b|\({prep}\)', raw, re.I) is not None


def load_dictionary(keys):
    """{key: [entries]} for the wanted keys from the Wiktionary extract (one pass, ~15 s)."""
    wanted = set(keys)
    found = {}
    rx = re.compile(r'"word": "([^"]+)"')
    with gzip.open(KAIKKI, 'rt', encoding='utf-8') as f:
        for line in f:
            if not any(w.lower().translate(QUOTES) in wanted for w in rx.findall(line)):
                continue
            e = json.loads(line)
            w = e.get('word', '').lower().translate(QUOTES)
            if e.get('lang_code') == 'en' and w in wanted:
                found.setdefault(w, []).append(e)
    return found


def pointer_targets(keys, dictionary):
    return {t for k in keys for e in dictionary.get(k, []) for _, _, t in usable_senses(e) if t}


def candidates_for(key, prep, dictionary, follow=True):
    out = []
    for e in dictionary.get(key, []):
        for g, raw, target in usable_senses(e):
            if prep and not marks_preposition(raw, prep):
                continue
            if target:
                if follow:
                    out += candidates_for(target, None, dictionary, follow=False)
                continue
            out.append((g, e['word'], e.get('pos')))
    return out


def define(expression, note, dictionary):
    """(definition, matched headword, part of speech) or None."""
    note_words = set(tokens(note or '')) - EDGE_WORDS - PREPOSITIONS
    for key, prep in lookup_keys(expression):
        candidates = candidates_for(key, prep, dictionary)
        if not candidates:
            continue
        if note_words:
            return next((c for c in candidates if note_words & set(tokens(c[0]))), None)
        return candidates[0]
    return None


def stars(value):
    return (value or '').count('*')


def phrase_register(spoken, general, academic):
    scores = {'informal': stars(spoken), 'formal': stars(general), 'academic': stars(academic)}
    top = max(scores.values())
    leaders = [k for k, v in scores.items() if v == top]
    return leaders[0] if len(leaders) == 1 else 'neutral'


def stable_id(prefix, text):
    return f"{prefix}.{hashlib.sha1(text.encode()).hexdigest()[:10]}"


def find_examples(formulas):
    """{formula: (text, source_id, sentence_id, document title)} -- one real sentence each."""
    con = sqlite3.connect(f'file:{CORPUS}?mode=ro', uri=True)
    sql = ("SELECT s.sentence_id, s.original_text, d.source_id, d.original_title FROM sentences s "
           "JOIN documents d ON d.document_id = s.document_id "
           "WHERE s.acquisition_mode IN ('general_sample','literary_full_pass') ORDER BY d.source_id DESC, s.sentence_id")
    patterns = {f: re.compile(r'(?<![A-Za-z])' + r'\s+'.join(re.escape(w) for w in f.split()) + r'(?![A-Za-z])', re.I) for f in formulas}
    found = {}
    by_first = {}
    for f in formulas:
        by_first.setdefault(tokens(f)[0] if tokens(f) else f, []).append(f)
    for sid, text, source, title in con.execute(sql):
        n = len(text.split())
        if n < 4 or n > 22 or '\n' in text:
            continue
        toks = set(tokens(text))
        for first, fs in by_first.items():
            if first not in toks:
                continue
            for f in fs:
                if f not in found and patterns[f].search(text):
                    found[f] = (text.strip(), source, sid, title)
        if len(found) == len(formulas):
            break
    con.close()
    return found


def main():
    phrase_rows = [json.loads(l) for l in PHRASE_JSONL.open()]
    with (LISTS / 'PHRASE.csv').open(encoding='utf-8-sig') as f:
        csv_rows = list(csv.DictReader(f))
    by_expr = {r['expression'].strip().upper(): r for r in phrase_rows}

    phrases = []
    phrase_variants = set()
    missing_example = []
    for row in csv_rows:
        expr = row['expression'].strip()
        display, note = split_note(expr)
        vs = variants(display)
        phrase_variants |= vs | {strip_edges(v) for v in vs}
        src = by_expr.get(expr.upper())
        example = src['source_example'] if src else None
        example_source = 'PHRASE List (Martinez & Schmitt 2012), BNC example'
        if not example:
            missing_example.append(display)
        phrases.append(dict(
            id=stable_id('phrase', expr), expression=display, meaningNote=note,
            register=phrase_register(row['spoken'], row['general_writing'], row['academic_writing']),
            example=example, exampleSource=example_source if example else None,
            list='PHRASE', listRank=int(row['integrated_rank']),
        ))

    def credit_for(source, sid, title):
        return f'Tatoeba sentence {sid} (CC BY 2.0 FR)' if source.startswith('tatoeba') else f'Project Gutenberg: {title} (public domain in the US)'

    if missing_example:
        found = find_examples(missing_example)
        for p in phrases:
            if p['example'] is None and p['expression'] in found:
                text, source, sid, title = found[p['expression']]
                p['example'], p['exampleSource'] = text, credit_for(source, sid, title)
        missing_example = [e for e in missing_example if e not in found]
        phrases = [p for p in phrases if p['example']]

    with (LISTS / 'AFL.csv').open(encoding='utf-8-sig') as f:
        afl = list(csv.DictReader(f))
    removed = {'overlap_with_PHRASE': [], 'negative_teaching_worth': [], 'filler_place_or_fragment': [], 'variant_of_kept_formula': [], 'no_corpus_example': []}
    kept = []
    for row in afl:
        formula = row['formula'].strip()
        t = tuple(tokens(formula))
        if t in phrase_variants or strip_edges(t) in phrase_variants:
            removed['overlap_with_PHRASE'].append(formula)
        elif row['group'] == 'core' and float(row['ftw']) < 0:
            removed['negative_teaching_worth'].append(formula)
        elif FILLER_OR_PLACE.search(formula.lower()) or t[0] in LEADING_FRAGMENT or t[-1] in TRAILING_FRAGMENT:
            removed['filler_place_or_fragment'].append(formula)
        else:
            kept.append(row)
    kept_tokens = {tuple(tokens(r['formula'])) for r in kept}
    containers = kept_tokens | phrase_variants
    final = []
    for row in kept:
        t = tuple(tokens(row['formula']))
        if (len(t) > 1 and t[-1] in ARTICLES and t[:-1] in kept_tokens) or any(contains(c, t) for c in containers):
            removed['variant_of_kept_formula'].append(row['formula'])
        else:
            final.append(row)

    examples = find_examples([r['formula'] for r in final])
    for row in final:
        formula = row['formula'].strip()
        ex = examples.get(formula)
        if not ex:
            removed['no_corpus_example'].append(formula)
            continue
        text, source, sid, title = ex
        credit = credit_for(source, sid, title)
        phrases.append(dict(
            id=stable_id('afl', formula), expression=formula, meaningNote=None,
            register='informal' if row['group'] == 'spoken' else 'academic',
            example=text, exampleSource=credit,
            list=f"AFL ({row['group']})", listRank=int(row['rank']),
        ))

    all_keys = {k for p in phrases for k, _ in lookup_keys(p['expression'])}
    dictionary = load_dictionary(all_keys)
    missing_targets = pointer_targets(all_keys, dictionary) - set(dictionary)
    if missing_targets:
        dictionary.update(load_dictionary(missing_targets))
    for p in phrases:
        hit = define(p['expression'], p['meaningNote'], dictionary)
        p['definition'] = hit[0] if hit else None
        p['definitionSource'] = f"Wiktionary: \"{hit[1]}\" ({hit[2]}), CC BY-SA 4.0" if hit else None
    editorial = json.loads(EDITORIAL_DEFINITIONS.read_text())['definitions']
    for p in phrases:
        entry = editorial.get(p['id'])
        if p['definition'] is None and entry:
            if entry[0] != p['expression']:
                raise SystemExit(f"editorial definition {p['id']} is for {entry[0]!r}, not {p['expression']!r}")
            p['definition'], p['definitionSource'] = entry[1], 'editorial'

    # Day order: a fixed shuffle (by id hash), so consecutive days mix lists and registers.
    phrases.sort(key=lambda p: hashlib.sha1(p['id'].encode()).hexdigest())
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(dict(
        schemaVersion='phrases-daily-v1',
        note='Phrase of the day: shown one per local day (index = days since 1970-01-01 mod count). Separate from lessons; never scheduled or graded.',
        sources=[
            dict(list='PHRASE', citation='Martinez, R. & Schmitt, N. (2012). A Phrasal Expressions List. Applied Linguistics 33(3).'),
            dict(list='AFL', citation='Simpson-Vlach, R. & Ellis, N. C. (2010). An Academic Formulas List. Applied Linguistics 31(4).'),
            dict(list='examples', citation='Tatoeba (tatoeba.org, CC BY 2.0 FR); Project Gutenberg (public domain in the US).'),
            dict(list='definitions', citation='English Wiktionary contributors, via kaikki.org; CC BY-SA 4.0 (adapted definitions stay under CC BY-SA).'),
        ],
        phrases=phrases,
    ), ensure_ascii=False, indent=1))

    regs = {}
    for p in phrases:
        regs[p['register']] = regs.get(p['register'], 0) + 1
    print(json.dumps(dict(
        total=len(phrases), phrase_list=sum(p['list'] == 'PHRASE' for p in phrases),
        afl_input=len(afl), afl_kept=sum(p['list'].startswith('AFL') for p in phrases),
        removed={k: len(v) for k, v in removed.items()}, removed_samples={k: v[:8] for k, v in removed.items()},
        phrase_list_dropped_no_example=missing_example, register=regs,
        definitions=dict(wiktionary=sum(1 for p in phrases if p['definition'] and p['definitionSource'] != 'editorial'),
                         editorial=sum(1 for p in phrases if p['definitionSource'] == 'editorial'),
                         missing=sum(1 for p in phrases if not p['definition']))), ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
