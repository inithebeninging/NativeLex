"""Stage 5A step 1: parse the Open English WordNet WN-LMF XML (stdlib-only, no pip
dependency, so no virtualenv is needed) and load it into stage5's own sqlite tables, then
match Stage 4 headwords against it without touching Stage 4 at all (read-only connection).

Design notes:
- WordNet lemmas are canonical citation forms; headwords are raw corpus spellings. We
  distinguish an exact *spelling* match (headword.spelling == WN Lemma.writtenForm or WN
  Form.writtenForm, byte-for-byte, case-sensitive) from a *base-form* match that goes through
  Stage 4's own inflection_candidates bridge (headword -> its asserted lemma headword -> that
  lemma's exact WN match). Case-insensitive matches are recorded separately as
  'casefold_candidate' and are NEVER used to populate sense data -- this is what keeps
  'Apple' from silently inheriting 'apple's WordNet entry.
- This file only creates/extends tables inside the Stage 5 database that build_all.py manages;
  it never writes to stage4/output/nativelex_integrated.sqlite (opened read-only, uri mode=ro).
"""
import gzip
import json
import re
import sqlite3
import xml.etree.ElementTree as ET
from pathlib import Path

POS_STANDARD = {'n': 'noun', 'v': 'verb', 'a': 'adjective', 's': 'adjective', 'r': 'adverb'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS wn_lexical_entries (
  id TEXT PRIMARY KEY, lemma TEXT NOT NULL, lemma_casefold TEXT NOT NULL, pos_raw TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wn_forms (
  lexical_entry_id TEXT NOT NULL REFERENCES wn_lexical_entries(id), written_form TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wn_senses (
  id TEXT PRIMARY KEY, lexical_entry_id TEXT NOT NULL REFERENCES wn_lexical_entries(id),
  synset_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wn_sense_relations (
  sense_id TEXT NOT NULL, rel_type TEXT NOT NULL, target_sense_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wn_synsets (
  id TEXT PRIMARY KEY, ili TEXT, pos_raw TEXT NOT NULL, lexfile TEXT, definition TEXT
);
CREATE TABLE IF NOT EXISTS wn_synset_examples (
  synset_id TEXT NOT NULL REFERENCES wn_synsets(id), example_text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wn_synset_relations (
  synset_id TEXT NOT NULL, rel_type TEXT NOT NULL, target_synset_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wn_forms_entry ON wn_forms(lexical_entry_id);
CREATE INDEX IF NOT EXISTS idx_wn_forms_written ON wn_forms(written_form);
CREATE INDEX IF NOT EXISTS idx_wn_lexical_entries_lemma ON wn_lexical_entries(lemma);
CREATE INDEX IF NOT EXISTS idx_wn_lexical_entries_casefold ON wn_lexical_entries(lemma_casefold);
CREATE INDEX IF NOT EXISTS idx_wn_senses_entry ON wn_senses(lexical_entry_id);
CREATE INDEX IF NOT EXISTS idx_wn_senses_synset ON wn_senses(synset_id);
CREATE INDEX IF NOT EXISTS idx_wn_sense_relations_sense ON wn_sense_relations(sense_id);
CREATE INDEX IF NOT EXISTS idx_wn_synset_examples_synset ON wn_synset_examples(synset_id);
CREATE INDEX IF NOT EXISTS idx_wn_synset_relations_synset ON wn_synset_relations(synset_id);

CREATE TABLE IF NOT EXISTS headword_wordnet_matches (
  headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL REFERENCES wn_lexical_entries(id),
  match_method TEXT NOT NULL CHECK (match_method IN
    ('exact_lemma','exact_form','stage4_lemma_bridge','casefold_candidate')),
  match_confidence TEXT NOT NULL CHECK (match_confidence IN ('high','medium','low')),
  evidence_json TEXT,
  PRIMARY KEY (headword_id, wn_lexical_entry_id, match_method)
);
CREATE INDEX IF NOT EXISTS idx_hw_matches_headword ON headword_wordnet_matches(headword_id);

CREATE TABLE IF NOT EXISTS headword_dictionary_senses (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL,
  wn_lemma TEXT NOT NULL, standardized_pos TEXT NOT NULL, wn_sense_id TEXT NOT NULL,
  synset_id TEXT NOT NULL, definition TEXT, synonyms_json TEXT, antonyms_json TEXT,
  examples_json TEXT, semantic_relations_json TEXT, dictionary_source TEXT NOT NULL,
  match_method TEXT NOT NULL, match_confidence TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hwds_headword ON headword_dictionary_senses(headword_id);
"""


def load_wordnet_xml(gz_path):
    entries, senses, sense_relations = {}, [], []
    forms = []
    synsets, examples, synset_relations = {}, [], []
    with gzip.open(gz_path, 'rb') as stream:
        for event, elem in ET.iterparse(stream, events=('end',)):
            tag = elem.tag
            if tag == 'LexicalEntry':
                eid = elem.get('id')
                lemma_el = elem.find('Lemma')
                entries[eid] = (lemma_el.get('writtenForm'), lemma_el.get('partOfSpeech'))
                for form_el in elem.findall('Form'):
                    forms.append((eid, form_el.get('writtenForm')))
                for sense_el in elem.findall('Sense'):
                    sid = sense_el.get('id')
                    senses.append((sid, eid, sense_el.get('synset')))
                    for rel_el in sense_el.findall('SenseRelation'):
                        sense_relations.append((sid, rel_el.get('relType'), rel_el.get('target')))
                elem.clear()
            elif tag == 'Synset':
                sid = elem.get('id')
                definition_el = elem.find('Definition')
                synsets[sid] = (elem.get('ili'), elem.get('partOfSpeech'), elem.get('lexfile'),
                                 definition_el.text if definition_el is not None else None)
                for ex_el in elem.findall('Example'):
                    if ex_el.text:
                        examples.append((sid, ex_el.text))
                for rel_el in elem.findall('SynsetRelation'):
                    synset_relations.append((sid, rel_el.get('relType'), rel_el.get('target')))
                elem.clear()
    return entries, forms, senses, sense_relations, synsets, examples, synset_relations


def build_wn_tables(dst, gz_path, report):
    entries, forms, senses, sense_relations, synsets, examples, synset_relations = load_wordnet_xml(gz_path)
    cur = dst.cursor()
    cur.executemany('INSERT INTO wn_lexical_entries VALUES (?,?,?,?)',
                     [(eid, lemma, lemma.casefold(), pos) for eid, (lemma, pos) in entries.items()])
    cur.executemany('INSERT INTO wn_forms VALUES (?,?)', forms)
    cur.executemany('INSERT INTO wn_senses VALUES (?,?,?)', senses)
    cur.executemany('INSERT INTO wn_sense_relations VALUES (?,?,?)', sense_relations)
    cur.executemany('INSERT INTO wn_synsets VALUES (?,?,?,?,?)',
                     [(sid, ili, pos, lexfile, defn) for sid, (ili, pos, lexfile, defn) in synsets.items()])
    cur.executemany('INSERT INTO wn_synset_examples VALUES (?,?)', examples)
    cur.executemany('INSERT INTO wn_synset_relations VALUES (?,?,?)', synset_relations)
    dst.commit()
    report['wordnet_raw'] = {
        'lexical_entries': len(entries), 'forms': len(forms), 'senses': len(senses),
        'sense_relations': len(sense_relations), 'synsets': len(synsets),
        'examples': len(examples), 'synset_relations': len(synset_relations),
    }


def build_matches(dst, report):
    cur = dst.cursor()
    headwords = dst.execute('SELECT id, spelling, casefold_key FROM stage4_headwords').fetchall()
    lemma_to_entries = {}
    for eid, lemma, _casefold, _pos in dst.execute('SELECT id, lemma, lemma_casefold, pos_raw FROM wn_lexical_entries'):
        lemma_to_entries.setdefault(lemma, []).append(eid)
    casefold_to_entries = {}
    for eid, lemma, casefold, _pos in dst.execute('SELECT id, lemma, lemma_casefold, pos_raw FROM wn_lexical_entries'):
        casefold_to_entries.setdefault(casefold, []).append(eid)
    form_to_entries = {}
    for entry_id, written_form in dst.execute('SELECT lexical_entry_id, written_form FROM wn_forms'):
        form_to_entries.setdefault(written_form, []).append(entry_id)
    lemma_headword_of = {form: lemma for form, lemma in dst.execute(
        'SELECT form_headword_id, lemma_headword_id FROM stage4_inflection_candidates')}
    spelling_by_id = {hid: spelling for hid, spelling, _ in headwords}

    counts = {'exact_lemma': 0, 'exact_form': 0, 'stage4_lemma_bridge': 0, 'casefold_candidate': 0}
    rows = []
    for hid, spelling, casefold in headwords:
        matched_exactly = False
        for eid in lemma_to_entries.get(spelling, []):
            rows.append((hid, eid, 'exact_lemma', 'high', json.dumps({'headword_spelling': spelling})))
            counts['exact_lemma'] += 1
            matched_exactly = True
        for eid in form_to_entries.get(spelling, []):
            rows.append((hid, eid, 'exact_form', 'high', json.dumps({'headword_spelling': spelling})))
            counts['exact_form'] += 1
            matched_exactly = True
        if not matched_exactly:
            lemma_hid = lemma_headword_of.get(hid)
            if lemma_hid and lemma_hid in spelling_by_id:
                base_spelling = spelling_by_id[lemma_hid]
                for eid in lemma_to_entries.get(base_spelling, []):
                    rows.append((hid, eid, 'stage4_lemma_bridge', 'medium', json.dumps(
                        {'headword_spelling': spelling, 'base_headword_id': lemma_hid,
                         'base_spelling': base_spelling})))
                    counts['stage4_lemma_bridge'] += 1
        # Case-insensitive candidates are recorded for human review only, never to supply
        # sense data -- this is what keeps Apple/apple, Bill/bill, May/may from merging.
        for eid in casefold_to_entries.get(casefold, []):
            lemma_of_eid = dst.execute('SELECT lemma FROM wn_lexical_entries WHERE id=?', (eid,)).fetchone()[0]
            if lemma_of_eid != spelling:
                rows.append((hid, eid, 'casefold_candidate', 'low', json.dumps(
                    {'headword_spelling': spelling, 'wn_lemma': lemma_of_eid,
                     'note': 'case differs; not used to merge or supply sense data'})))
                counts['casefold_candidate'] += 1

    cur.executemany('INSERT OR IGNORE INTO headword_wordnet_matches VALUES (?,?,?,?,?)', rows)
    dst.commit()
    report['matches'] = counts


def build_sense_data(dst, report):
    cur = dst.cursor()
    synonyms_by_synset = {}
    for sid, eid in dst.execute('SELECT synset_id, lexical_entry_id FROM wn_senses'):
        lemma = dst.execute('SELECT lemma FROM wn_lexical_entries WHERE id=?', (eid,)).fetchone()[0]
        synonyms_by_synset.setdefault(sid, set()).add(lemma)
    examples_by_synset = {}
    for sid, text in dst.execute('SELECT synset_id, example_text FROM wn_synset_examples'):
        examples_by_synset.setdefault(sid, []).append(text)
    synset_rel_by_synset = {}
    for sid, rel, target in dst.execute('SELECT synset_id, rel_type, target_synset_id FROM wn_synset_relations'):
        synset_rel_by_synset.setdefault(sid, []).append({'relType': rel, 'target_synset': target})
    antonym_targets_by_sense = {}
    for sid, rel, target in dst.execute(
            "SELECT sense_id, rel_type, target_sense_id FROM wn_sense_relations WHERE rel_type='antonym'"):
        antonym_targets_by_sense.setdefault(sid, []).append(target)
    lemma_of_entry = dict(dst.execute('SELECT id, lemma FROM wn_lexical_entries'))
    entry_of_sense = {}
    for sid, eid, synset in dst.execute('SELECT id, lexical_entry_id, synset_id FROM wn_senses'):
        entry_of_sense[sid] = (eid, synset)
    synset_row = {sid: (pos, defn) for sid, _ili, pos, _lex, defn in
                  dst.execute('SELECT id, ili, pos_raw, lexfile, definition FROM wn_synsets')}

    rows = []
    for hid, eid, method, confidence, _evidence in dst.execute(
            "SELECT headword_id, wn_lexical_entry_id, match_method, match_confidence, evidence_json "
            "FROM headword_wordnet_matches WHERE match_method != 'casefold_candidate'"):
        wn_lemma = lemma_of_entry[eid]
        for sense_id, _e, synset_id in dst.execute(
                'SELECT id, lexical_entry_id, synset_id FROM wn_senses WHERE lexical_entry_id=?', (eid,)):
            pos_raw, definition = synset_row[synset_id]
            synonyms = sorted(synonyms_by_synset.get(synset_id, set()) - {wn_lemma})
            antonym_lemmas = sorted({lemma_of_entry[entry_of_sense[t][0]]
                                      for t in antonym_targets_by_sense.get(sense_id, [])
                                      if t in entry_of_sense})
            row_id = f'{hid}::{sense_id}'
            rows.append((
                row_id, hid, eid, wn_lemma, POS_STANDARD.get(pos_raw, pos_raw), sense_id, synset_id,
                definition, json.dumps(synonyms, ensure_ascii=False), json.dumps(antonym_lemmas, ensure_ascii=False),
                json.dumps(examples_by_synset.get(synset_id, []), ensure_ascii=False),
                json.dumps(synset_rel_by_synset.get(synset_id, []), ensure_ascii=False),
                'Open English Wordnet 2026', method, confidence))
    cur = dst.cursor()
    cur.executemany('INSERT OR IGNORE INTO headword_dictionary_senses VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    dst.commit()
    report['sense_rows'] = len(rows)


def build(dst, gz_path, report):
    dst.executescript(SCHEMA)
    build_wn_tables(dst, gz_path, report)
    build_matches(dst, report)
    build_sense_data(dst, report)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/nativelex_dictionary.sqlite'))
    parser.add_argument('--wordnet-gz', type=Path, default=Path('dictionary_sources/english-wordnet-2026.xml.gz'))
    args = parser.parse_args()
    args.db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(args.db)
    rep = {}
    build(conn, args.wordnet_gz, rep)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
