"""Stage 7 section 3: example candidate search. Batch queries (one IN(...) query per shard per
phase, not one query per word) against Stage6/6B's existing inverted index (word_occurrences).

Filters applied here (hard filters, before any scoring):
  - exact lemma/surface match only counted as 'confirmed'; casefold_candidate matches are kept
    but tagged review_status='casefold_unconfirmed' (never silently promoted).
  - POS conflict: Stage6B already has review_status/bridged_base_headword_id columns. Stage6
    itself never had those (added only in the 6B schema revision), so for Stage6 rows we derive
    the equivalent by LEFT JOINing its own pos_conflicts table.
  - quality_assessment.quality_pass = 1 required (hard filter, not just a score factor).
  - license/distribution_status is NOT a hard filter here (local research is allowed on
    blocked_pending_review / us_only_confirmed content) -- it is recorded per candidate so later
    stages can report the public-distributable subset separately, per Stage6B's fail-closed
    policy ("자기 자신의 배포가능 여부"와 "예문의 배포가능 여부" 분리).
"""
import hashlib
import json
import sqlite3

import unified_corpus


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _headword_pos(con):
    pos_by_hid = {}
    for hid, pos in con.execute(
            "SELECT headword_id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        pos_by_hid.setdefault(hid, set()).add(pos)
    return pos_by_hid


def search_shard(con, shard, headword_ids, phase, pos_known):
    """shard in {'s6','s6b'}. Returns list of candidate row tuples ready for insertion."""
    placeholders = ','.join('?' * len(headword_ids))
    if shard == 's6':
        woc_tbl, qa_tbl, doc_tbl, src_tbl, sent_tbl = (
            'word_occurrences', 'quality_assessment', 'documents', 'corpus_sources', 'sentences')
        conflict_tbl = 'pos_conflicts'
        has_review_cols = False
    else:
        woc_tbl, qa_tbl, doc_tbl, src_tbl, sent_tbl = (
            's6b.word_occurrences', 's6b.quality_assessment', 's6b.documents',
            's6b.corpus_sources', 's6b.sentences')
        conflict_tbl = None
        has_review_cols = True

    extra_cols = ("w.review_status, w.bridged_base_headword_id" if has_review_cols
                  else "'auto_ok' as review_status, NULL as bridged_base_headword_id")
    acq_col = "s.acquisition_mode" if shard == 's6b' else "NULL as acquisition_mode"

    sql = f"""
        SELECT w.id, w.headword_id, w.sentence_id, w.token_index, w.original_surface, w.lemma,
               w.pos, w.matching_method, w.confidence, w.candidate_sense_ids_json,
               w.character_start, w.character_end, {extra_cols}, q.quality_pass,
               {acq_col}, src.source_id, src.distribution_status
        FROM {woc_tbl} w
        JOIN {qa_tbl} q ON q.sentence_id = w.sentence_id
        JOIN {sent_tbl} s ON s.sentence_id = w.sentence_id
        JOIN {doc_tbl} d ON d.document_id = s.document_id
        JOIN {src_tbl} src ON src.source_id = d.source_id
        WHERE w.headword_id IN ({placeholders}) AND q.quality_pass = 1
    """
    rows = con.execute(sql, headword_ids).fetchall()

    conflict_set = set()
    if conflict_tbl:
        cur = con.execute(
            f"SELECT headword_id, sentence_id, token_index FROM {conflict_tbl} "
            f"WHERE headword_id IN ({placeholders})", headword_ids)
        conflict_set = {(r[0], r[1], r[2]) for r in cur}

    out = []
    for (wid, hid, sid, tok_idx, surface, lemma, pos, method, confidence, cand_sense_json,
         cstart, cend, review_status, bridged_base, quality_pass, acq_mode, source_id,
         dist_status) in rows:
        if (hid, sid, tok_idx) in conflict_set:
            review_status = 'review_required_pos_conflict'
        if method.startswith('casefold'):
            review_status = 'casefold_unconfirmed'
        known_pos = pos_known.get(hid)
        inflection_validated = bool(known_pos) and _std_pos(pos) in (known_pos or set())
        out.append((
            _id('ex7cand', phase, shard, hid, sid, tok_idx), hid, None, phase, shard, sid,
            tok_idx, surface, lemma, pos, method, confidence,
            review_status if review_status else 'auto_ok',
            cand_sense_json, cstart, cend, acq_mode, source_id, dist_status,
            inflection_validated,
        ))
    return out


UNIVERSAL_TO_STANDARD = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                          'ADJ': 'adjective', 'ADV': 'adverb'}


def _std_pos(pos):
    return UNIVERSAL_TO_STANDARD.get(pos)


def run(con, out_con, phase, spelling_to_hid):
    """spelling_to_hid: dict spelling -> headword_id, defines the exact word set for this phase."""
    headword_ids = list(spelling_to_hid.values())
    pos_known = _headword_pos(con)
    spelling_by_hid = {v: k for k, v in spelling_to_hid.items()}

    total_inserted = 0
    for shard in ('s6', 's6b'):
        batch = search_shard(con, shard, headword_ids, phase, pos_known)
        rows = [(cid, hid, spelling_by_hid.get(hid), ph, sh, sid, tidx, surf, lemma, pos,
                  method, conf, rs, cand_json, cs, ce, acq, srcid, dist)
                for (cid, hid, _none, ph, sh, sid, tidx, surf, lemma, pos, method, conf, rs,
                     cand_json, cs, ce, acq, srcid, dist, _validated) in batch]
        out_con.executemany(
            'INSERT OR IGNORE INTO example_candidates VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            rows)
        total_inserted += len(rows)
    out_con.commit()
    return {'phase': phase, 'headwords': len(headword_ids), 'candidates_inserted': total_inserted}


if __name__ == '__main__':
    import argparse
    import csv
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()

    ROOT = Path(__file__).resolve().parent.parent.parent
    csv_path = (ROOT / 'stage5c' / 'output' / 'pilot_50.csv' if args.phase == 'pilot_50'
                else ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv')
    spelling_to_hid = {}
    with open(csv_path, encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            spelling_to_hid[row['spelling']] = row['headword_id']

    con = unified_corpus.connect()
    import schema
    out_path = ROOT / 'stage7' / 'output' / 'stage7.sqlite'
    out_con = schema.init_db(out_path)
    rep = run(con, out_con, args.phase, spelling_to_hid)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
