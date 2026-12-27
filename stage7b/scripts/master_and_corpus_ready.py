"""Stage 7B section 6 (Master vs Corpus-ready): Master Pool keeps every headword with genuine
lexical value regardless of corpus evidence -- only pure proper names, meaningless inflections,
and archaic-only words are excluded. Corpus-ready Pool is the subset that Stage6+6B actually has
at least one real sentence for (exact or casefold match), i.e. ready for Stage7's example engine.
"""
import connect

EXCLUDED_FROM_MASTER = {'고유명사', '독립_의미_없는_활용형', '고어'}


def run(con, out_con):
    assignments = out_con.execute(
        'SELECT headword_id, spelling, category_v2 FROM corrected_pool_assignment').fetchall()

    occ_hids = set()
    for shard, tbl in (('s6', 's6.word_occurrences'), ('s6b', 's6b.word_occurrences')):
        for r in con.execute(f'SELECT DISTINCT headword_id FROM {tbl}'):
            occ_hids.add(r[0])

    master_rows, ready_rows = [], []
    for hid, spelling, cat in assignments:
        included = int(cat not in EXCLUDED_FROM_MASTER)
        reason = ('장기 학습 후보로 보존' if included else
                  f'카테고리={cat} - 고유명사 단독/의미없는 활용형/고어 중 하나라 Master Pool에서 제외')
        master_rows.append((hid, spelling, cat, included, reason))

    occ_detail = {}
    for shard, tbl in (('s6', 's6.word_occurrences'), ('s6b', 's6b.word_occurrences')):
        for hid, method, sid in con.execute(f'SELECT headword_id, matching_method, sentence_id FROM {tbl}'):
            d = occ_detail.setdefault(hid, {'exact': 0, 'sentences': set()})
            if method.startswith('exact'):
                d['exact'] += 1
            d['sentences'].add((shard, sid))

    spelling_by_hid = {r[0]: r[1] for r in assignments}
    for hid, spelling, cat, included, _ in master_rows:
        if included and hid in occ_hids:
            d = occ_detail.get(hid, {'exact': 0, 'sentences': set()})
            ready_rows.append((hid, spelling, len(d['sentences']), d['exact']))

    out_con.executemany('INSERT OR REPLACE INTO master_pool VALUES (?,?,?,?,?)', master_rows)
    out_con.executemany('INSERT OR REPLACE INTO corpus_ready_pool VALUES (?,?,?,?)', ready_rows)
    out_con.commit()

    return {'master_pool_size': sum(r[3] for r in master_rows),
            'master_pool_excluded': sum(1 for r in master_rows if not r[3]),
            'corpus_ready_pool_size': len(ready_rows)}


if __name__ == '__main__':
    import json
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
