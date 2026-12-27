"""Stage 6B: word_occurrences for stage6b's own sentences (Gutenberg + new Tatoeba), using the
same exact-vs-casefold-candidate matching rule as Stage 6/5B (casefold never auto-merges a
different-case headword). Where Stage 6B's POS-conflict bridge (pos_conflict_analysis.py) found
a base-form match for an inflected VERB usage, candidate_sense_ids draws from the BASE form's
senses and bridged_base_headword_id is recorded -- but review_status stays 'review_required',
never silently promoted to a confirmed sense.
"""
import json

UNIVERSAL_TO_STANDARD = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                          'ADJ': 'adjective', 'ADV': 'adverb'}
SKIP_POS = {'PUNCT', 'SPACE', 'SYM', 'X'}


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def build(con, report):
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

    # Bridge base-form lookup computed inline (not from word_occurrence_bridges, which is keyed
    # to STAGE6's sentence IDs from a retroactive analysis of Stage 6's existing conflicts --
    # irrelevant to stage6b's own, different sentence instances). base_headword_by_hid maps an
    # inflected headword straight to its base form, independent of which sentence it appears in.
    base_headword_by_hid = dict(con.execute(
        'SELECT headword_id, base_headword_id FROM stage5c.inflection_v2 '
        'WHERE is_inflected_surface_form=1 AND base_headword_id IS NOT NULL'))

    rows, conflict_rows = [], []
    total, skipped, exact, casefold, no_match, bridged_count = 0, 0, 0, 0, 0, 0
    cur = con.execute(
        "SELECT sentence_id, token_index, surface_form, lemma, pos, char_start, char_end, "
        "is_entity, entity_label FROM token_analysis")
    for sid, tok_idx, surface, lemma, pos, cstart, cend, is_ent, ent_label in cur:
        total += 1
        if pos in SKIP_POS:
            skipped += 1
            continue
        method, hid, matched_spelling = None, None, None
        if surface in spelling_to_hid:
            method, hid, matched_spelling = 'exact_surface', spelling_to_hid[surface], surface
        elif lemma in spelling_to_hid and lemma != surface:
            method, hid, matched_spelling = 'exact_lemma', spelling_to_hid[lemma], lemma
        if method:
            exact += 1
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
                casefold += 1
            else:
                no_match += 1
                continue

        std_pos = UNIVERSAL_TO_STANDARD.get(pos)
        known_pos = dict_pos_by_hid.get(hid)
        candidate_senses, bridged_base, review_status = None, None, 'auto_ok'
        if known_pos:
            if std_pos and std_pos in known_pos:
                candidate_senses = sense_ids_by_hid_pos.get((hid, std_pos), [])
            elif std_pos and std_pos not in known_pos:
                base_hid = base_headword_by_hid.get(hid)
                base_senses = sense_ids_by_hid_pos.get((base_hid, std_pos), []) if base_hid else []
                if base_senses:
                    bridged_base = base_hid
                    candidate_senses = base_senses
                    review_status = 'review_required_bridged'
                else:
                    review_status = 'review_required_pos_conflict'
                conflict_rows.append((_id('conflict', sid, tok_idx), hid, sid, tok_idx, pos,
                                       json.dumps(sorted(known_pos), ensure_ascii=False),
                                       'bridged' if bridged_base else 'unbridged',
                                       f'코퍼스 POS({pos}->{std_pos})가 사전 품사({sorted(known_pos)})와 불일치'))
        confidence = 'high' if method.startswith('exact') else 'low'
        rows.append((
            _id('occ', sid, tok_idx), hid, matched_spelling, sid, tok_idx, cstart, cend,
            surface, lemma, pos, method, confidence, int(bool(is_ent)),
            json.dumps(candidate_senses, ensure_ascii=False) if candidate_senses is not None else None,
            bridged_base, review_status))
        if bridged_base:
            bridged_count += 1
        if len(rows) >= 5000:
            con.executemany('INSERT OR IGNORE INTO word_occurrences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
            con.executemany('INSERT OR IGNORE INTO pos_conflicts VALUES (?,?,?,?,?,?,?,?)', conflict_rows)
            con.commit()
            rows, conflict_rows = [], []
    con.executemany('INSERT OR IGNORE INTO word_occurrences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.executemany('INSERT OR IGNORE INTO pos_conflicts VALUES (?,?,?,?,?,?,?,?)', conflict_rows)
    con.commit()

    report['inverted_index_v2'] = {
        'total_tokens': total, 'skipped': skipped, 'matched_exact': exact,
        'matched_casefold_candidate': casefold, 'no_match': no_match,
        'bridged_occurrences': bridged_count,
    }


if __name__ == '__main__':
    import argparse
    import sqlite3
    from pathlib import Path
    ROOT = Path(__file__).resolve().parent.parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--stage5b-db', type=Path, default=ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    parser.add_argument('--stage5c-db', type=Path, default=ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite')
    args = parser.parse_args()
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5c_db.resolve()}?mode=ro' AS stage5c")
    rep = {}
    build(con, rep)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
