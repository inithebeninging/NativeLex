"""Stage 9 section 6: public-distribution-first example integration. Pilot50 reuses Stage7B's
already-computed public_pre_filter result directly (448 examples, MMR re-run on public-safe
candidates before selection, not filtered afterward). Beta600 never had that re-run in Stage7B,
so this module applies the SAME method fresh here -- writing only to Stage9's own DB, Stage7B is
untouched. Max 20/word, no low-quality padding, sentence_id shared by id across words.
"""
import hashlib
import json

import connect

CFG = connect.CFG['example_integration']
MAX_N = CFG['max_examples_per_word']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def reuse_pilot50_public_pre_filter(con):
    rows = con.execute(
        "SELECT headword_id, spelling, rank, candidate_id FROM s7b.example_profile_selection "
        "WHERE profile='public_pre_filter'").fetchall()
    out = []
    for hid, spelling, rank, cid in rows:
        cand = con.execute(
            'SELECT source_shard, sentence_id FROM s7.example_candidates WHERE id=?', (cid,)).fetchone()
        if cand:
            out.append((hid, rank, cand[0], cand[1], cid, 'reused_stage7_public'))
    return out


def rerun_public_mmr_beta600(con):
    """Same lightweight re-selection method as Stage7B's pre_filter_reselect, applied to Beta600
    (Stage7B only ran this for Pilot50)."""
    cand = con.execute("""
        SELECT c.id, c.headword_id, c.spelling, s.total_score, sd.final_sense_id, sd.baseline_sense_id,
               c.pos, c.source_id, c.source_shard, c.sentence_id
        FROM s7.example_candidates c
        JOIN s7.example_scores s ON s.candidate_id = c.id
        LEFT JOIN s7.sense_disambiguation sd ON sd.candidate_id = c.id
        WHERE c.phase='beta_600' AND c.distribution_status='allowed_with_conditions'
    """).fetchall()
    by_word = {}
    for cid, hid, spelling, score, fsense, bsense, pos, src, shard, sid in cand:
        by_word.setdefault(hid, []).append(dict(cid=cid, score=score, sense=fsense or bsense,
                                                   pos=pos, src=src, shard=shard, sid=sid))
    out = []
    for hid, items in by_word.items():
        items.sort(key=lambda r: -r['score'])
        selected = []
        for item in items:
            if len(selected) >= MAX_N:
                break
            redund = 0.0
            for s in selected:
                overlap = sum([item['sense'] == s['sense'], item['pos'] == s['pos'],
                                item['src'] == s['src']]) / 3.0
                redund = max(redund, overlap)
            if redund >= 0.9 and selected:
                continue
            selected.append(item)
        for rank, item in enumerate(selected, start=1):
            out.append((hid, rank, item['shard'], item['sid'], item['cid'], 'rerun_mmr_public'))
    return out


def run(con, out_con):
    pilot_rows = reuse_pilot50_public_pre_filter(con)
    beta_rows = rerun_public_mmr_beta600(con)
    all_rows = pilot_rows + beta_rows
    db_rows = [(_id('sep', hid, shard, sid), hid, rank, shard, sid, cid, method)
               for hid, rank, shard, sid, cid, method in all_rows]
    out_con.executemany('INSERT OR IGNORE INTO selected_examples_public VALUES (?,?,?,?,?,?,?)', db_rows)
    out_con.commit()

    import collections
    per_word = collections.Counter(r[0] for r in all_rows)
    zero_examples = sum(1 for n in per_word.values() if n == 0)
    return {'pilot_50_reused': len(pilot_rows), 'beta_600_rerun': len(beta_rows),
            'total': len(all_rows), 'distinct_headwords': len(per_word),
            'max_per_word_observed': max(per_word.values()) if per_word else 0}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
