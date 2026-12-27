"""Stage 5B: proper-noun candidate signal from Open English Wordnet 2026-plus.

We do NOT re-import the whole 2026-plus edition. We parse only <LexicalEntry> elements (ids +
Lemma writtenForm/pos) from both files already on disk -- the 2026-plus gz here, and Stage 5A's
already-recorded standard-2026 entries (mirrored read-only from the Stage 5A database) -- and
keep only the INCREMENTAL lemma strings that exist in 2026-plus but not in the 2026 standard
edition. Those are presumed-name candidates (the 2026-plus release notes describe this exact
edition difference). This is evidence of "listed as a name in Namenet", not proof that a
headword has no general-vocabulary sense -- callers must never exclude solely on this signal,
per task section 4 ("고유명사 등재 여부만으로 일반 어휘 의미를 제거하지 않는다").
"""
import gzip
import json
import xml.etree.ElementTree as ET

SCHEMA = """
CREATE TABLE IF NOT EXISTS namenet_candidate_lemmas (lemma TEXT PRIMARY KEY, pos_raw TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS headword_namenet_candidates (
  headword_id TEXT PRIMARY KEY, lemma TEXT NOT NULL, pos_raw TEXT NOT NULL
);
"""


def _plus_lemmas(gz_path):
    lemmas = {}
    with gzip.open(gz_path, 'rb') as stream:
        for event, elem in ET.iterparse(stream, events=('end',)):
            if elem.tag == 'LexicalEntry':
                lemma_el = elem.find('Lemma')
                lemmas[elem.get('id')] = (lemma_el.get('writtenForm'), lemma_el.get('partOfSpeech'))
                elem.clear()
    return lemmas


def build(dst, gz_path, report):
    dst.executescript(SCHEMA)
    plus_entries = _plus_lemmas(gz_path)
    standard_ids = {r[0] for r in dst.execute('SELECT id FROM wn_lexical_entries')}
    incremental = {eid: v for eid, v in plus_entries.items() if eid not in standard_ids}

    candidate_lemmas = {}
    for lemma, pos in incremental.values():
        candidate_lemmas[lemma] = pos  # last pos wins if duplicate lemma, informational only

    cur = dst.cursor()
    cur.executemany('INSERT OR IGNORE INTO namenet_candidate_lemmas VALUES (?,?)',
                     list(candidate_lemmas.items()))

    headwords = dst.execute('SELECT id, spelling FROM stage4_headwords').fetchall()
    rows = [(hid, spelling, candidate_lemmas[spelling]) for hid, spelling in headwords
            if spelling in candidate_lemmas]
    cur.executemany('INSERT OR IGNORE INTO headword_namenet_candidates VALUES (?,?,?)', rows)
    dst.commit()

    report['namenet'] = {
        'plus_edition_entries': len(plus_entries), 'standard_edition_entries': len(standard_ids),
        'incremental_name_candidate_entries': len(incremental),
        'distinct_candidate_lemmas': len(candidate_lemmas),
        'headwords_matched_as_name_candidate': len(rows),
    }


if __name__ == '__main__':
    import argparse
    import sqlite3
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, required=True)
    parser.add_argument('--gz', type=Path, default=Path('dictionary_sources/english-wordnet-2026-plus.xml.gz'))
    args = parser.parse_args()
    conn = sqlite3.connect(args.db)
    rep = {}
    build(conn, args.gz, rep)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
