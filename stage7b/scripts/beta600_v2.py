"""Stage 7B section 11: new Beta600 candidates from the corrected pool. Two selection methods
compared: mechanical_top600 (pure score ranking) vs diversity_aware (caps any single POS/
sense-count/collocation tier so the list doesn't collapse into one flavor of word, the same
MMR-style redundancy idea used in Stage7's example selection). Neither is final -- Pilot50 stays
untouched, this is explicitly provisional per the task spec.
"""
import json

import connect

LEARNABLE_CATEGORIES = {'현대_일반_영어_학습_후보', '상급_일반_어휘', '기초단어의_심화의미'}


def _tier(value, edges):
    for i, e in enumerate(edges):
        if value <= e:
            return i
    return len(edges)


def run(con, out_con, n=600):
    candidates = out_con.execute("""
        SELECT cra.headword_id, cra.spelling, cpa.category_v2, ps.total_score,
               ps.collocation_richness, cis.wn_exact_lemma_count + cis.kaikki_real_sense_count_v2 as sense_total
        FROM corpus_ready_pool cra
        JOIN corrected_pool_assignment cpa ON cpa.headword_id = cra.headword_id
        JOIN priority_score_v2 ps ON ps.headword_id = cra.headword_id
        JOIN corrected_independent_sense cis ON cis.headword_id = cra.headword_id
        WHERE cpa.category_v2 IN ({})
    """.format(','.join(repr(c) for c in LEARNABLE_CATEGORIES))).fetchall()

    pos_sets = {}
    for shard, woc in (('s6', 's6.word_occurrences'), ('s6b', 's6b.word_occurrences')):
        for hid, pos in con.execute(f'SELECT DISTINCT headword_id, pos FROM {woc}'):
            pos_sets.setdefault(hid, set()).add(pos)

    enriched = []
    for hid, spelling, cat, score, colloc, sense_total in candidates:
        pos_sig = tuple(sorted(pos_sets.get(hid, set())))
        sense_tier = _tier(sense_total, [1, 3, 8])
        colloc_tier = _tier(colloc, [0.1, 1.0, 3.0])
        enriched.append(dict(hid=hid, spelling=spelling, cat=cat, score=score,
                              pos_sig=pos_sig, sense_tier=sense_tier, colloc_tier=colloc_tier))

    # method 1: mechanical top-N
    mech = sorted(enriched, key=lambda r: -r['score'])[:n]
    mech_rows = [(i + 1, r['hid'], r['spelling'], r['cat'], r['score'], 'mechanical_top600', None)
                 for i, r in enumerate(mech)]

    # method 2: diversity-aware greedy with per-dimension share cap
    cap_share = 0.34
    by_dim_count = {'pos_sig': {}, 'sense_tier': {}, 'colloc_tier': {}}
    remaining = sorted(enriched, key=lambda r: -r['score'])
    selected = []
    while remaining and len(selected) < n:
        picked_idx = None
        for i, r in enumerate(remaining):
            total_if_added = len(selected) + 1
            ok = True
            for dim, key in (('pos_sig', r['pos_sig']), ('sense_tier', r['sense_tier']),
                              ('colloc_tier', r['colloc_tier'])):
                cur = by_dim_count[dim].get(key, 0)
                if len(selected) >= 10 and (cur + 1) / total_if_added > cap_share:
                    ok = False
                    break
            if ok:
                picked_idx = i
                break
        if picked_idx is None:
            picked_idx = 0  # no candidate satisfies caps -- take best remaining anyway (allow fewer constraints over strict exclusion)
        r = remaining.pop(picked_idx)
        selected.append(r)
        for dim, key in (('pos_sig', r['pos_sig']), ('sense_tier', r['sense_tier']), ('colloc_tier', r['colloc_tier'])):
            by_dim_count[dim][key] = by_dim_count[dim].get(key, 0) + 1

    div_rows = [(i + 1, r['hid'], r['spelling'], r['cat'], r['score'], 'diversity_aware',
                 json.dumps({'pos_sig': r['pos_sig'], 'sense_tier': r['sense_tier'], 'colloc_tier': r['colloc_tier']}))
                for i, r in enumerate(selected)]

    out_con.executemany('INSERT OR REPLACE INTO beta600_v2 VALUES (?,?,?,?,?,?,?)', mech_rows + div_rows)
    out_con.commit()
    return {'candidates_considered': len(enriched), 'mechanical_selected': len(mech_rows),
            'diversity_aware_selected': len(div_rows)}


def compare_with_old(con, out_con):
    import csv
    from pathlib import Path
    ROOT = connect.ROOT
    old_csv = ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv'
    old_spellings = set()
    with open(old_csv, encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            old_spellings.add(row['spelling'])

    new_spellings = {r[0] for r in out_con.execute(
        "SELECT spelling FROM beta600_v2 WHERE selection_method='diversity_aware'")}
    removed = old_spellings - new_spellings
    added = new_spellings - old_spellings
    kept = old_spellings & new_spellings

    removed_reasons = {}
    for w in removed:
        hid = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (w,)).fetchone()
        if not hid:
            removed_reasons[w] = 'headword 없음'
            continue
        row = out_con.execute('SELECT category_v2 FROM corrected_pool_assignment WHERE headword_id=?', (hid[0],)).fetchone()
        removed_reasons[w] = row[0] if row else '불명'
    return {'old_total': len(old_spellings), 'new_total': len(new_spellings),
            'kept': len(kept), 'removed': len(removed), 'added': len(added),
            'removed_reason_distribution': {k: v for k, v in list(removed_reasons.items())[:0]} or
                                             __import__('collections').Counter(removed_reasons.values())}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    rep['comparison'] = dict(compare_with_old(con, out_con))
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))
