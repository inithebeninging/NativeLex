"""Stage 5B: stream-parse the kaikki.org English Wiktionary extract and load only the parts
relevant to our 101,715-headword pool. The 3.2GB-uncompressed file is NEVER loaded whole --
gzip.open() + json.loads() per line, one line in memory at a time.

Tag vocabulary used below was taken from an empirical full-file scan (see
stage5b/README.md section 2 "Kaikki 태그 프로파일링"), not guessed: register tags
(archaic/obsolete/dated/historical/slang/informal/colloquial/formal/vulgar/derogatory/
offensive/euphemistic/humorous/dialectal/nonstandard/proscribed/rare/uncommon/misspelling),
region tags (US/UK/Canada/Australia/Scotland/Ireland/India/New-Zealand/Wales), abbreviation
tags (abbreviation/initialism/acronym/clipping), and the crucial 'form-of'/'alt-of' sense tags
that mark a sense as merely a cross-reference to another headword's inflected/alternative form
rather than an independent definition. pos=='name' is kaikki's own proper-noun category
(confirmed empirically: 202,381 of 1,499,161 entries).

This file only writes to the Stage 5B database it is called from (via build_all.py); it never
touches kaikki's own downloaded file or any Stage 1-5A output.
"""
import gzip
import hashlib
import json

REGISTER_TAGS = {
    'archaic': 'archaic', 'obsolete': 'obsolete', 'dated': 'dated', 'historical': 'historical',
    'slang': 'slang', 'informal': 'informal', 'colloquial': 'informal', 'formal': 'formal',
    'vulgar': 'vulgar', 'derogatory': 'derogatory', 'offensive': 'offensive',
    'euphemistic': 'euphemistic', 'humorous': 'humorous', 'dialectal': 'dialectal',
    'nonstandard': 'nonstandard', 'proscribed': 'nonstandard', 'rare': 'rare', 'uncommon': 'rare',
    'misspelling': 'noise_candidate', 'idiomatic': 'idiomatic',
}
REGION_TAGS = {'US': 'US', 'UK': 'UK', 'Canada': 'Canada', 'Australia': 'Australia',
                'Scotland': 'UK-regional', 'Ireland': 'Ireland', 'India': 'India',
                'New-Zealand': 'New-Zealand', 'Wales': 'UK-regional'}
ABBREVIATION_TAGS = {'abbreviation', 'initialism', 'acronym', 'clipping'}
FORM_OF_TAGS = {'form-of', 'alt-of'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS kaikki_entries (
  id TEXT PRIMARY KEY, word TEXT NOT NULL, pos TEXT NOT NULL, lang_code TEXT,
  etymology_text TEXT, head_template TEXT
);
CREATE TABLE IF NOT EXISTS kaikki_senses (
  id TEXT PRIMARY KEY, kaikki_entry_id TEXT NOT NULL REFERENCES kaikki_entries(id),
  sense_ordinal INTEGER NOT NULL, gloss TEXT, raw_gloss TEXT,
  raw_tags_json TEXT NOT NULL, normalized_register_tags_json TEXT NOT NULL,
  normalized_region_tags_json TEXT NOT NULL, is_abbreviation INTEGER NOT NULL,
  is_form_of_reference INTEGER NOT NULL, examples_json TEXT, topics_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kaikki_forms (
  kaikki_entry_id TEXT NOT NULL REFERENCES kaikki_entries(id), form TEXT NOT NULL, tags_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kaikki_sounds (
  kaikki_entry_id TEXT NOT NULL REFERENCES kaikki_entries(id), ipa TEXT, enpr TEXT, tags_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kaikki_entry_relations (
  kaikki_entry_id TEXT NOT NULL REFERENCES kaikki_entries(id), rel_type TEXT NOT NULL, related_word TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kaikki_multiword_entries (
  id TEXT PRIMARY KEY, phrase TEXT NOT NULL, pos TEXT NOT NULL, gloss TEXT,
  all_tokens_in_pool INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS headword_kaikki_matches (
  headword_id TEXT NOT NULL, kaikki_entry_id TEXT NOT NULL REFERENCES kaikki_entries(id),
  match_method TEXT NOT NULL CHECK (match_method IN ('exact_word', 'casefold_candidate')),
  PRIMARY KEY (headword_id, kaikki_entry_id)
);
CREATE INDEX IF NOT EXISTS idx_kaikki_senses_entry ON kaikki_senses(kaikki_entry_id);
CREATE INDEX IF NOT EXISTS idx_kaikki_forms_entry ON kaikki_forms(kaikki_entry_id);
CREATE INDEX IF NOT EXISTS idx_headword_kaikki_headword ON headword_kaikki_matches(headword_id);
"""


def _entry_id(word, pos, ordinal):
    return hashlib.sha256(f'{word}\x1f{pos}\x1f{ordinal}'.encode()).hexdigest()[:24]


def build(dst, gz_path, report):
    dst.executescript(SCHEMA)
    spellings = {r[0] for r in dst.execute('SELECT spelling FROM stage4_headwords')}
    casefolds = {}
    for spelling in spellings:
        casefolds.setdefault(spelling.casefold(), []).append(spelling)
    spelling_to_headword = dict(dst.execute('SELECT spelling, id FROM stage4_headwords'))

    entry_rows, sense_rows, form_rows, sound_rows, relation_rows = [], [], [], [], []
    multiword_rows, match_rows = [], []
    counts = {'total_lines': 0, 'single_token_matched_entries': 0, 'casefold_only_entries': 0,
              'multiword_entries_kept': 0, 'skipped_non_english': 0}

    with gzip.open(gz_path, 'rt', encoding='utf-8') as stream:
        for ordinal, line in enumerate(stream):
            if not line.strip():
                continue
            d = json.loads(line)
            counts['total_lines'] += 1
            if d.get('lang_code') not in (None, 'en'):
                counts['skipped_non_english'] += 1
                continue
            word = d.get('word', '')
            pos = d.get('pos', '')

            if ' ' in word:
                tokens = word.split(' ')
                all_in_pool = all(t in spellings for t in tokens)
                if all_in_pool:
                    gloss = None
                    for s in d.get('senses') or []:
                        if s.get('glosses'):
                            gloss = s['glosses'][0]
                            break
                    mw_id = _entry_id(word, pos, ordinal)
                    multiword_rows.append((mw_id, word, pos, gloss, 1))
                    counts['multiword_entries_kept'] += 1
                continue

            matched_spellings = []
            if word in spellings:
                matched_spellings.append(('exact_word', word))
            for alt_spelling in casefolds.get(word.casefold(), []):
                if alt_spelling != word:
                    matched_spellings.append(('casefold_candidate', alt_spelling))
            if not matched_spellings:
                continue

            eid = _entry_id(word, pos, ordinal)
            entry_rows.append((eid, word, pos, d.get('lang_code'), d.get('etymology_text'),
                                (d.get('head_templates') or [{}])[0].get('name')))
            for method, alt_spelling in matched_spellings:
                hid = spelling_to_headword[alt_spelling]
                match_rows.append((hid, eid, method))
                if method == 'exact_word':
                    counts['single_token_matched_entries'] += 1
                else:
                    counts['casefold_only_entries'] += 1

            for i, s in enumerate(d.get('senses') or []):
                raw_tags = s.get('tags') or []
                register = sorted({REGISTER_TAGS[t] for t in raw_tags if t in REGISTER_TAGS})
                region = sorted({REGION_TAGS[t] for t in raw_tags if t in REGION_TAGS})
                is_abbrev = int(any(t in ABBREVIATION_TAGS for t in raw_tags))
                is_form_of = int(any(t in FORM_OF_TAGS for t in raw_tags))
                glosses = s.get('glosses') or []
                raw_glosses = s.get('raw_glosses') or []
                examples = [e.get('text') for e in (s.get('examples') or []) if e.get('text')]
                topics = s.get('topics') or []
                sense_rows.append((
                    f'{eid}::{i}', eid, i, glosses[0] if glosses else None,
                    raw_glosses[0] if raw_glosses else None, json.dumps(raw_tags, ensure_ascii=False),
                    json.dumps(register, ensure_ascii=False), json.dumps(region, ensure_ascii=False),
                    is_abbrev, is_form_of, json.dumps(examples, ensure_ascii=False),
                    json.dumps(topics, ensure_ascii=False)))

            for f in d.get('forms') or []:
                form_rows.append((eid, f.get('form'), json.dumps(f.get('tags') or [], ensure_ascii=False)))
            for snd in d.get('sounds') or []:
                if snd.get('ipa') or snd.get('enpr'):
                    sound_rows.append((eid, snd.get('ipa'), snd.get('enpr'),
                                        json.dumps(snd.get('tags') or [], ensure_ascii=False)))
            for rel_type in ('synonyms', 'antonyms', 'hypernyms', 'hyponyms', 'derived', 'related'):
                for rel in d.get(rel_type) or []:
                    if rel.get('word'):
                        relation_rows.append((eid, rel_type[:-1], rel['word']))

    cur = dst.cursor()
    cur.executemany('INSERT INTO kaikki_entries VALUES (?,?,?,?,?,?)', entry_rows)
    cur.executemany('INSERT INTO kaikki_senses VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', sense_rows)
    cur.executemany('INSERT INTO kaikki_forms VALUES (?,?,?)', form_rows)
    cur.executemany('INSERT INTO kaikki_sounds VALUES (?,?,?,?)', sound_rows)
    cur.executemany('INSERT INTO kaikki_entry_relations VALUES (?,?,?)', relation_rows)
    cur.executemany('INSERT INTO kaikki_multiword_entries VALUES (?,?,?,?,?)', multiword_rows)
    cur.executemany('INSERT OR IGNORE INTO headword_kaikki_matches VALUES (?,?,?)', match_rows)
    dst.commit()

    counts['entries'] = len(entry_rows)
    counts['senses'] = len(sense_rows)
    counts['forms'] = len(form_rows)
    counts['sounds'] = len(sound_rows)
    counts['relations'] = len(relation_rows)
    counts['matched_headwords_exact'] = len({r[0] for r in match_rows if r[2] == 'exact_word'})
    counts['matched_headwords_casefold_only'] = len(
        {r[0] for r in match_rows if r[2] == 'casefold_candidate'} -
        {r[0] for r in match_rows if r[2] == 'exact_word'})
    report['kaikki'] = counts
