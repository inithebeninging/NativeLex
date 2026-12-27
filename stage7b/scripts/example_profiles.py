"""Stage 7B section 8: Research vs Public Distribution example profiles for Pilot 50 (Stage7's
own selection stays untouched -- this reads it read-only via the s7 ATTACH alias). Compares
post_filter (take Research's already-MMR-selected examples, drop non-public ones afterward) vs
pre_filter (restrict the candidate pool to public-safe sentences BEFORE running selection, so MMR
can substitute a different public-safe example instead of just losing the slot).
"""
import hashlib
import json

import connect

CFG = connect.CFG


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def research_profile(con, out_con):
    rows = con.execute("""
        SELECT se.headword_id, c.spelling, se.rank, se.candidate_id, c.distribution_status
        FROM s7.selected_examples se JOIN s7.example_candidates c ON c.id = se.candidate_id
        WHERE se.phase='pilot_50' AND se.mmr_lambda=0.7
    """).fetchall()
    return rows


def post_filter(research_rows):
    return [r for r in research_rows if r[4] == 'allowed_with_conditions']


def pre_filter_reselect(con, out_con, max_n=20):
    """Lightweight re-selection restricted to public-safe candidates: rank by existing
    example_scores.total_score and apply the same sense/pos/source redundancy penalty idea as
    Stage7's MMR, but only over the distribution_status='allowed_with_conditions' subset."""
    cand = con.execute("""
        SELECT c.id, c.headword_id, c.spelling, s.total_score, sd.final_sense_id, sd.baseline_sense_id,
               c.pos, c.source_id
        FROM s7.example_candidates c
        JOIN s7.example_scores s ON s.candidate_id = c.id
        LEFT JOIN s7.sense_disambiguation sd ON sd.candidate_id = c.id
        WHERE c.phase='pilot_50' AND c.distribution_status='allowed_with_conditions'
    """).fetchall()
    by_word = {}
    for cid, hid, spelling, score, fsense, bsense, pos, src in cand:
        by_word.setdefault(hid, []).append(dict(cid=cid, spelling=spelling, score=score,
                                                   sense=fsense or bsense, pos=pos, src=src))
    out = []
    for hid, items in by_word.items():
        items.sort(key=lambda r: -r['score'])
        selected = []
        for item in items:
            if len(selected) >= max_n:
                break
            redund = 0.0
            for s in selected:
                overlap = sum([item['sense'] == s['sense'], item['pos'] == s['pos'], item['src'] == s['src']]) / 3.0
                redund = max(redund, overlap)
            if redund >= 0.9 and len(selected) > 0:
                continue
            selected.append(item)
        for rank, item in enumerate(selected, start=1):
            out.append((hid, item['spelling'], rank, item['cid'], 'allowed_with_conditions'))
    return out


def run(con, out_con):
    research_rows = research_profile(con, out_con)
    public_post = post_filter(research_rows)
    public_pre = pre_filter_reselect(con, out_con)

    def persist(rows, profile):
        db_rows = [(_id('eps', profile, r[0], r[3]), profile, r[0], r[1], r[2], r[3], r[4]) for r in rows]
        out_con.executemany('INSERT OR REPLACE INTO example_profile_selection VALUES (?,?,?,?,?,?,?)', db_rows)

    persist(research_rows, 'research')
    persist(public_post, 'public_post_filter')
    persist(public_pre, 'public_pre_filter')
    out_con.commit()

    import collections
    research_by_word = collections.Counter(r[0] for r in research_rows)
    post_by_word = collections.Counter(r[0] for r in public_post)
    pre_by_word = collections.Counter(r[0] for r in public_pre)
    words = set(research_by_word) | set(post_by_word) | set(pre_by_word)
    return {
        'research_total': len(research_rows), 'public_post_filter_total': len(public_post),
        'public_pre_filter_total': len(public_pre),
        'words_with_zero_public_examples_post_filter': sum(1 for h in words if post_by_word.get(h, 0) == 0),
        'words_with_zero_public_examples_pre_filter': sum(1 for h in words if pre_by_word.get(h, 0) == 0),
        'pre_filter_recovered_more_examples_for_n_words': sum(
            1 for h in words if pre_by_word.get(h, 0) > post_by_word.get(h, 0)),
    }


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
