"""Stage 6 section 7: word_occurrences inverted index, matching corpus tokens to Stage5B/5C
headword_ids. Reuses the same exact-vs-casefold-candidate distinction established in Stage5B/5C
-- casefold matches are recorded as low-confidence candidates and NEVER silently merged into a
different-case headword (so a PROPN-tagged 'Apple' token is never auto-linked to the common noun
'apple' headword on casefold alone; it is tried as exact first, and if that fails, recorded as a
named_entity-flagged casefold candidate for human review, not a confirmed match).

No WordNet sense ID is ever confirmed here. Where a headword has known WordNet POS categories,
the occurrence's own spaCy POS is used only to NARROW a list of POS-compatible candidate senses
(candidate_sense_ids_json); if the corpus POS does not match ANY known dictionary POS for that
headword, this is recorded as a conflict for review, not auto-resolved either direction.
"""
import json
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS word_occurrences (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, lexical_unit_candidate TEXT,
  sentence_id TEXT NOT NULL, token_index INTEGER NOT NULL,
  character_start INTEGER NOT NULL, character_end INTEGER NOT NULL,
  original_surface TEXT NOT NULL, lemma TEXT NOT NULL, pos TEXT NOT NULL,
  matching_method TEXT NOT NULL CHECK (matching_method IN
    ('exact_surface','exact_lemma','casefold_surface_candidate','casefold_lemma_candidate')),
  confidence TEXT NOT NULL CHECK (confidence IN ('high','low')),
  named_entity_flag INTEGER NOT NULL, candidate_sense_ids_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_word_occ_headword ON word_occurrences(headword_id);
CREATE INDEX IF NOT EXISTS idx_word_occ_sentence ON word_occurrences(sentence_id);

CREATE TABLE IF NOT EXISTS pos_conflicts (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, sentence_id TEXT NOT NULL,
  token_index INTEGER NOT NULL, corpus_pos TEXT NOT NULL, known_dictionary_pos_json TEXT NOT NULL,
  basis TEXT NOT NULL
);
"""

UNIVERSAL_TO_STANDARD = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                          'ADJ': 'adjective', 'ADV': 'adverb'}
SKIP_POS = {'PUNCT', 'SPACE', 'SYM', 'X'}


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def build(con, report):
    con.executescript(SCHEMA)
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    casefold_to_hids = {}
    for spelling, hid in spelling_to_hid.items():
        casefold_to_hids.setdefault(spelling.casefold(), []).append((spelling, hid))

    dict_pos_by_hid = {}
    for hid, pos in con.execute(
            "SELECT headword_id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        dict_pos_by_hid.setdefault(hid, set()).add(pos)
    sense_ids_by_hid_pos = {}
    for hid, sid, pos in con.execute(
            "SELECT headword_id, id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        sense_ids_by_hid_pos.setdefault((hid, pos), []).append(sid)

    now = datetime.now(timezone.utc).isoformat()
    occ_rows, conflict_rows = [], []
    total_tokens, skipped, matched_exact, matched_casefold, no_match = 0, 0, 0, 0, 0

    cur = con.execute(
        "SELECT sentence_id, token_index, surface_form, lemma, pos, char_start, char_end, "
        "is_entity, entity_label FROM token_analysis")
    for sid, tok_idx, surface, lemma, pos, cstart, cend, is_ent, ent_label in cur:
        total_tokens += 1
        if pos in SKIP_POS:
            skipped += 1
            continue
        method, hid, matched_spelling = None, None, None
        if surface in spelling_to_hid:
            method, hid, matched_spelling = 'exact_surface', spelling_to_hid[surface], surface
        elif lemma in spelling_to_hid and lemma != surface:
            method, hid, matched_spelling = 'exact_lemma', spelling_to_hid[lemma], lemma
        if method:
            matched_exact += 1
        else:
            for candidate_text in (surface, lemma):
                for cf_spelling, cf_hid in casefold_to_hids.get(candidate_text.casefold(), []):
                    if cf_spelling != candidate_text:
                        method = 'casefold_surface_candidate' if candidate_text == surface else 'casefold_lemma_candidate'
                        hid, matched_spelling = cf_hid, cf_spelling
                        break
                if method:
                    break
            if method:
                matched_casefold += 1
            else:
                no_match += 1
                continue

        std_pos = UNIVERSAL_TO_STANDARD.get(pos)
        known_pos = dict_pos_by_hid.get(hid)
        candidate_senses = None
        if known_pos:
            if std_pos and std_pos in known_pos:
                candidate_senses = sense_ids_by_hid_pos.get((hid, std_pos), [])
            elif std_pos and std_pos not in known_pos:
                conflict_rows.append((
                    _id('conflict', sid, tok_idx), hid, sid, tok_idx, pos,
                    json.dumps(sorted(known_pos), ensure_ascii=False),
                    f'코퍼스 POS({pos}->{std_pos})가 사전에 기록된 품사({sorted(known_pos)})와 불일치'))
        confidence = 'high' if method.startswith('exact') else 'low'
        occ_rows.append((
            _id('occ', sid, tok_idx), hid, matched_spelling, sid, tok_idx, cstart, cend,
            surface, lemma, pos, method, confidence, int(bool(is_ent)),
            json.dumps(candidate_senses, ensure_ascii=False) if candidate_senses is not None else None))

        if len(occ_rows) >= 5000:
            con.executemany('INSERT OR IGNORE INTO word_occurrences VALUES '
                             '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', occ_rows)
            con.executemany('INSERT OR IGNORE INTO pos_conflicts VALUES (?,?,?,?,?,?,?)', conflict_rows)
            con.commit()
            occ_rows, conflict_rows = [], []
    con.executemany('INSERT OR IGNORE INTO word_occurrences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', occ_rows)
    con.executemany('INSERT OR IGNORE INTO pos_conflicts VALUES (?,?,?,?,?,?,?)', conflict_rows)
    con.commit()

    report['inverted_index'] = {
        'total_tokens_scanned': total_tokens, 'skipped_punct_space': skipped,
        'matched_exact': matched_exact, 'matched_casefold_candidate': matched_casefold,
        'no_match': no_match,
        'pos_conflicts_flagged': con.execute('SELECT COUNT(*) FROM pos_conflicts').fetchone()[0],
    }


if __name__ == '__main__':
    import argparse
    import sqlite3
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus.sqlite'))
    parser.add_argument('--stage5b-db', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    args = parser.parse_args()
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    rep = {}
    build(con, rep)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
