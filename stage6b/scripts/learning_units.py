"""Stage 6B section 8: recompute Core Learning Pool unit counts across WordNet AND Kaikki
without double-counting when they plausibly describe the same meaning. Two senses are only
recorded as a 'merge candidate' (informational, never auto-merged) when their definition text
is near-identical after lightly normalizing it; everything else -- including same-headword,
same-POS senses with genuinely different glosses -- stays as separate, independently-counted
learning senses, per the explicit "의미 동일성이 확인되지 않은 경우 별도 후보로 보존" instruction.
"""
import json
import re
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS learning_unit_counts (
  headword_id TEXT PRIMARY KEY,
  lemma_pos_units_json TEXT NOT NULL, lemma_pos_unit_count INTEGER NOT NULL,
  wordnet_sense_count INTEGER NOT NULL, kaikki_sense_count INTEGER NOT NULL,
  merge_candidate_count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS merge_candidate_pairs (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, wordnet_sense_id TEXT NOT NULL,
  kaikki_sense_id TEXT NOT NULL, similarity_basis TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0
);
"""


def _norm_gloss(text):
    return re.sub(r'[^a-z0-9 ]', '', (text or '').lower()).strip()


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def build(con, report):
    con.executescript(SCHEMA)
    core_ids = [r[0] for r in con.execute(
        "SELECT headword_id FROM stage5c.primary_pool WHERE pool='Core Learning Pool'")]
    core_set = set(core_ids)

    wn_rows = {}
    for hid, sid, pos, defn in con.execute(
            "SELECT headword_id, id, standardized_pos, definition FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        if hid in core_set:
            wn_rows.setdefault(hid, []).append((sid, pos, defn))

    kaikki_pos_map = {'noun': 'noun', 'verb': 'verb', 'adj': 'adjective', 'adv': 'adverb'}
    kk_rows = {}
    for hid, eid, pos in con.execute(
            "SELECT hm.headword_id, hm.kaikki_entry_id, e.pos FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id WHERE hm.match_method='exact_word' "
            "AND e.pos != 'name'"):
        if hid not in core_set:
            continue
        for sid, gloss, is_form_of in con.execute(
                "SELECT id, gloss, is_form_of_reference FROM s5b.kaikki_senses WHERE kaikki_entry_id=?", (eid,)):
            if is_form_of:
                continue
            kk_rows.setdefault(hid, []).append((sid, kaikki_pos_map.get(pos, pos), gloss))

    rows, merge_rows = [], []
    now = datetime.now(timezone.utc).isoformat()
    for hid in core_ids:
        wn = wn_rows.get(hid, [])
        kk = kk_rows.get(hid, [])
        pos_units = {p for _s, p, _d in wn} | {p for _s, p, _d in kk}
        merges = 0
        for wsid, wpos, wdef in wn:
            wnorm = _norm_gloss(wdef)
            if not wnorm:
                continue
            for ksid, kpos, kdef in kk:
                if wpos != kpos:
                    continue
                knorm = _norm_gloss(kdef)
                if not knorm:
                    continue
                if wnorm == knorm or (len(wnorm) > 15 and (wnorm in knorm or knorm in wnorm)):
                    merge_rows.append((_id(wsid, ksid), hid, wsid, ksid,
                                        f'정규화된 정의 텍스트 일치/포함: "{wnorm[:50]}"', 0))
                    merges += 1
        rows.append((hid, json.dumps(sorted(pos_units), ensure_ascii=False), len(pos_units),
                      len(wn), len(kk), merges))

    con.executemany('INSERT OR IGNORE INTO learning_unit_counts VALUES (?,?,?,?,?,?)', rows)
    con.executemany('INSERT OR IGNORE INTO merge_candidate_pairs VALUES (?,?,?,?,?,?)', merge_rows)
    con.commit()

    report['learning_units'] = {
        'core_headwords': len(core_ids),
        'lemma_pos_units_total': sum(r[2] for r in rows),
        'wordnet_senses_total': sum(r[3] for r in rows),
        'kaikki_senses_total': sum(r[4] for r in rows),
        'merge_candidates_total': len(merge_rows),
        'net_distinct_senses_if_merge_candidates_collapsed':
            sum(r[3] for r in rows) + sum(r[4] for r in rows) - len(merge_rows),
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
