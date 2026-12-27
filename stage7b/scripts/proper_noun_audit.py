"""Stage 7B section 5: corrected proper-noun signal. Adds Kaikki's own pos='name' tag (never
consulted before -- root_cause_2) alongside the existing Namenet-diff signal, cross-referenced
with Stage6+6B's actual corpus PROPN ratio. A name signal does NOT blanket-exclude a headword --
if it also has a genuine non-name general sense (has_independent_sense_v2=1), it is marked
'고유명사와_일반어휘_공존' (coexistence) rather than removed, matching the user's instruction that
Tom's cat-sense or Apple's fruit-sense must be preserved even while Tom-as-a-name's frequency is
not counted as general-vocabulary frequency.
"""
import hashlib

import connect

CFG = connect.CFG
PLACEHOLDER_NAMES = set(CFG['proper_noun_rule_v2']['tatoeba_placeholder_names'])
HIGH_PROPN = CFG['proper_noun_rule_v2']['propn_ratio_high_threshold']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def run(con, out_con):
    kaikki_name_hids = {r[0] for r in con.execute("""
        SELECT DISTINCT hm.headword_id FROM s5b.headword_kaikki_matches hm
        JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id
        WHERE e.pos='name' AND hm.match_method='exact_word'
    """)}
    namenet_hids = {r[0] for r in con.execute('SELECT headword_id FROM s5b.headword_namenet_candidates')}
    has_ind = dict(out_con.execute('SELECT headword_id, has_independent_sense_v2 FROM corrected_independent_sense'))

    propn_counts = {}
    total_counts = {}
    for shard, tbl in (('s6', 's6.word_occurrences'), ('s6b', 's6b.word_occurrences')):
        for hid, pos, cnt in con.execute(f'SELECT headword_id, pos, COUNT(*) FROM {tbl} GROUP BY headword_id, pos'):
            total_counts[hid] = total_counts.get(hid, 0) + cnt
            if pos == 'PROPN':
                propn_counts[hid] = propn_counts.get(hid, 0) + cnt

    spelling_by_hid = dict(con.execute('SELECT id, spelling FROM s5b.stage4_headwords'))

    rows = []
    name_signal_hids = kaikki_name_hids | namenet_hids
    for hid in name_signal_hids | set(spelling_by_hid.keys()):
        spelling = spelling_by_hid.get(hid)
        if spelling is None:
            continue
        is_namenet = int(hid in namenet_hids)
        is_kaikki_name = int(hid in kaikki_name_hids)
        has_name_signal = is_namenet or is_kaikki_name
        total = total_counts.get(hid, 0)
        propn = propn_counts.get(hid, 0)
        ratio = (propn / total) if total else None
        has_general = bool(has_ind.get(hid, 0))
        is_placeholder = int(spelling in PLACEHOLDER_NAMES)

        if not has_name_signal:
            continue  # only store rows with an actual name signal (table is an audit overlay, not a full mirror)

        if has_general:
            status = '고유명사와_일반어휘_공존'
        else:
            status = '고유명사_단독'
        basis = (f'namenet={bool(is_namenet)}, kaikki_pos_name={bool(is_kaikki_name)}, '
                 f'일반의미보유={has_general}, 코퍼스PROPN비율={ratio}, placeholder={bool(is_placeholder)}')
        rows.append((hid, spelling, is_namenet, is_kaikki_name, int(has_general), ratio, total,
                      is_placeholder, status, basis))

    out_con.executemany('INSERT OR REPLACE INTO proper_noun_audit VALUES (?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()

    import collections
    status_counts = collections.Counter(r[8] for r in rows)
    return {'name_signal_headwords_total': len(rows), 'status_distribution': dict(status_counts),
            'high_propn_ratio_count': sum(1 for r in rows if r[5] and r[5] >= HIGH_PROPN)}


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
