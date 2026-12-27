"""Stage 5B: re-derive a corrected WordNet bridge layer, fixing two concrete Stage 5A issues
found on review (see stage5b/README.md section 3 for the full write-up with the 'hath'/'have'
example):

(1) POS-blind bridging -- Stage 5A's stage4_lemma_bridge matched ANY WordNet entry sharing the
    base form's spelling, regardless of whether the inflected headword's own part of speech
    (when known) was compatible. Stage 4's inflection_candidates.evidence_json actually carries
    a pos_raw hint (e.g. 'v' for verb) that Stage 5A's mirror copy silently dropped. Here we
    read it straight from Stage 4 (read-only) and check it against the matched WordNet entry's
    part of speech family before accepting the bridge.

(2) Register-tag propagation through bridges -- Stage 5A let a bridge-matched sense's register
    markers (e.g. "archaic") become the inflected headword's OWN tag, even though the marker
    actually describes one sense of the unrelated base form, not the surface form itself. Here,
    bridge-matched senses are tagged register_tags_suppressed=1 and the multi-level tagger
    (build_classification_v2.py) is required to ignore them for register/usage tags -- only
    direct (exact_lemma/exact_form) WordNet senses, or Kaikki's OWN direct entry for that exact
    surface spelling, may contribute a register tag.

Stage 5A's own database file is opened read-only and never modified.
"""
import json
import sqlite3

POS_STANDARD = {'n': 'noun', 'v': 'verb', 'a': 'adjective', 's': 'adjective', 'r': 'adverb'}
HINT_TO_FAMILY = {'n': 'noun', 'v': 'verb', 'j': 'adjective', 'r': 'adverb'}  # Stage4's own pos_raw codes

SCHEMA = """
CREATE TABLE IF NOT EXISTS stage5a_direct_wordnet_matches (
  headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL,
  match_method TEXT NOT NULL, match_confidence TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stage5a_direct_dictionary_senses (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL,
  wn_lemma TEXT NOT NULL, standardized_pos TEXT NOT NULL, wn_sense_id TEXT NOT NULL,
  synset_id TEXT NOT NULL, definition TEXT, synonyms_json TEXT, antonyms_json TEXT,
  examples_json TEXT, semantic_relations_json TEXT, dictionary_source TEXT NOT NULL,
  match_method TEXT NOT NULL, match_confidence TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stage5a_vocabulary_tags_reference (
  headword_id TEXT NOT NULL, tag TEXT NOT NULL, confidence TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stage5a_learning_status_reference (
  headword_id TEXT PRIMARY KEY, status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wordnet_bridge_matches_v2 (
  headword_id TEXT NOT NULL, lemma_headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL,
  pos_raw_hint TEXT, wn_pos_family TEXT NOT NULL, pos_compatible INTEGER,
  match_confidence TEXT NOT NULL CHECK (match_confidence IN ('medium', 'low')),
  evidence_json TEXT NOT NULL,
  PRIMARY KEY (headword_id, wn_lexical_entry_id)
);
CREATE TABLE IF NOT EXISTS headword_dictionary_senses_v2 (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, wn_lexical_entry_id TEXT NOT NULL,
  wn_lemma TEXT NOT NULL, standardized_pos TEXT NOT NULL, wn_sense_id TEXT NOT NULL,
  synset_id TEXT NOT NULL, definition TEXT, synonyms_json TEXT, antonyms_json TEXT,
  examples_json TEXT, semantic_relations_json TEXT, dictionary_source TEXT NOT NULL,
  match_method TEXT NOT NULL, match_confidence TEXT NOT NULL,
  register_tags_suppressed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hwds_v2_headword ON headword_dictionary_senses_v2(headword_id);
CREATE INDEX IF NOT EXISTS idx_bridge_v2_headword ON wordnet_bridge_matches_v2(headword_id);
"""


def _mirror_stage5a(dst, stage5a, report):
    cur = dst.cursor()
    direct_matches = stage5a.execute(
        "SELECT headword_id, wn_lexical_entry_id, match_method, match_confidence "
        "FROM headword_wordnet_matches WHERE match_method IN ('exact_lemma','exact_form')").fetchall()
    cur.executemany('INSERT INTO stage5a_direct_wordnet_matches VALUES (?,?,?,?)', direct_matches)

    direct_senses = stage5a.execute(
        "SELECT * FROM headword_dictionary_senses WHERE match_method IN ('exact_lemma','exact_form')").fetchall()
    cur.executemany('INSERT INTO stage5a_direct_dictionary_senses VALUES '
                     '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', direct_senses)

    tag_ref = stage5a.execute('SELECT headword_id, tag, confidence FROM vocabulary_tags').fetchall()
    cur.executemany('INSERT INTO stage5a_vocabulary_tags_reference VALUES (?,?,?)', tag_ref)
    status_ref = stage5a.execute('SELECT headword_id, status FROM vocabulary_learning_status').fetchall()
    cur.executemany('INSERT INTO stage5a_learning_status_reference VALUES (?,?)', status_ref)
    dst.commit()
    report['stage5a_mirror'] = {'direct_matches': len(direct_matches), 'direct_senses': len(direct_senses),
                                 'tags': len(tag_ref), 'statuses': len(status_ref)}


def _rebuild_bridge(dst, stage4, report):
    cur = dst.cursor()
    lemma_to_entries = {}
    for eid, lemma, pos in dst.execute('SELECT id, lemma, pos_raw FROM wn_lexical_entries'):
        lemma_to_entries.setdefault(lemma, []).append((eid, pos))
    spelling_by_id = dict(dst.execute('SELECT id, spelling FROM stage4_headwords'))
    directly_matched = {r[0] for r in dst.execute('SELECT headword_id FROM stage5a_direct_wordnet_matches')}

    raw_inflection = stage4.execute(
        'SELECT form_headword_id, lemma_headword_id, evidence_json FROM inflection_candidates').fetchall()

    bridge_rows, sense_rows = [], []
    stats = {'considered': 0, 'skipped_already_direct': 0, 'pos_compatible': 0,
              'pos_unconfirmed': 0, 'pos_mismatch_downgraded': 0}
    for form_hid, lemma_hid, evidence_json in raw_inflection:
        if form_hid in directly_matched:
            stats['skipped_already_direct'] += 1
            continue
        stats['considered'] += 1
        evidence = json.loads(evidence_json)
        pos_hint = evidence.get('pos_raw') or None
        expected_family = HINT_TO_FAMILY.get(pos_hint)
        base_spelling = spelling_by_id.get(lemma_hid)
        if base_spelling is None:
            continue
        for eid, wn_pos_raw in lemma_to_entries.get(base_spelling, []):
            wn_family = POS_STANDARD.get(wn_pos_raw, wn_pos_raw)
            if expected_family is None:
                compatible, confidence = None, 'medium'
                stats['pos_unconfirmed'] += 1
            elif expected_family == wn_family:
                compatible, confidence = 1, 'medium'
                stats['pos_compatible'] += 1
            else:
                compatible, confidence = 0, 'low'
                stats['pos_mismatch_downgraded'] += 1
            bridge_rows.append((form_hid, lemma_hid, eid, pos_hint, wn_family, compatible, confidence,
                                 json.dumps({'base_spelling': base_spelling, **evidence}, ensure_ascii=False)))

    cur.executemany('INSERT OR IGNORE INTO wordnet_bridge_matches_v2 VALUES (?,?,?,?,?,?,?,?)', bridge_rows)
    dst.commit()

    # Build sense rows for bridges that are not a confirmed mismatch (compatible=1 or unconfirmed=NULL).
    synonyms_by_synset, examples_by_synset, synrel_by_synset = {}, {}, {}
    for sid, eid in dst.execute('SELECT synset_id, lexical_entry_id FROM wn_senses'):
        lemma = dst.execute('SELECT lemma FROM wn_lexical_entries WHERE id=?', (eid,)).fetchone()[0]
        synonyms_by_synset.setdefault(sid, set()).add(lemma)
    for sid, text in dst.execute('SELECT synset_id, example_text FROM wn_synset_examples'):
        examples_by_synset.setdefault(sid, []).append(text)
    for sid, rel, target in dst.execute('SELECT synset_id, rel_type, target_synset_id FROM wn_synset_relations'):
        synrel_by_synset.setdefault(sid, []).append({'relType': rel, 'target_synset': target})
    lemma_of_entry = dict(dst.execute('SELECT id, lemma FROM wn_lexical_entries'))
    synset_row = {sid: (pos, defn) for sid, pos, defn in
                  dst.execute('SELECT id, pos_raw, definition FROM wn_synsets')}

    for form_hid, lemma_hid, eid, pos_hint, wn_family, compatible, confidence, evidence_json in bridge_rows:
        if compatible == 0:
            continue  # confirmed mismatch: kept in wordnet_bridge_matches_v2 for review, excluded from senses
        wn_lemma = lemma_of_entry[eid]
        for sense_id, synset_id in dst.execute(
                'SELECT id, synset_id FROM wn_senses WHERE lexical_entry_id=?', (eid,)):
            pos_raw, definition = synset_row[synset_id]
            synonyms = sorted(synonyms_by_synset.get(synset_id, set()) - {wn_lemma})
            row_id = f'{form_hid}::{sense_id}::bridge'
            sense_rows.append((
                row_id, form_hid, eid, wn_lemma, POS_STANDARD.get(pos_raw, pos_raw), sense_id, synset_id,
                definition, json.dumps(synonyms, ensure_ascii=False), json.dumps([], ensure_ascii=False),
                json.dumps(examples_by_synset.get(synset_id, []), ensure_ascii=False),
                json.dumps(synrel_by_synset.get(synset_id, []), ensure_ascii=False),
                'Open English Wordnet 2026', 'stage4_lemma_bridge', confidence, 1))

    direct_rows = dst.execute('SELECT * FROM stage5a_direct_dictionary_senses').fetchall()
    direct_rows_with_flag = [tuple(r) + (0,) for r in direct_rows]
    cur.executemany('INSERT OR IGNORE INTO headword_dictionary_senses_v2 VALUES '
                     '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', direct_rows_with_flag + sense_rows)
    dst.commit()
    stats['bridge_sense_rows'] = len(sense_rows)
    stats['direct_sense_rows_carried_over'] = len(direct_rows_with_flag)
    report['corrections'] = stats


def build(dst, stage4_db_path, stage5a_db_path, report):
    dst.executescript(SCHEMA)
    stage4 = sqlite3.connect(f'file:{stage4_db_path.resolve()}?mode=ro', uri=True)
    stage5a = sqlite3.connect(f'file:{stage5a_db_path.resolve()}?mode=ro', uri=True)
    _mirror_stage5a(dst, stage5a, report)
    _rebuild_bridge(dst, stage4, report)
    stage4.close()
    stage5a.close()
