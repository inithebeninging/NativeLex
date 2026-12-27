"""Stage 8 section 5: pronunciation confusion candidates, reusing Stage5B's CMUdict layer as-is
(no re-download). Syllable-count bucketing + a phoneme-bigram index keeps this out of O(N^2).
Words with no CMUdict match are excluded, never guessed. Multiple pronunciation variants are
each compared and kept separately.
"""
import hashlib
import json

import connect

CFG = connect.DIST_CFG['pronunciation_confusion']
MAX_DIST = CFG['phoneme_edit_distance_max']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _syllable_count(phonemes):
    return sum(1 for p in phonemes.split() if p[-1].isdigit())


def _strip_stress(phonemes):
    return [p.rstrip('012') for p in phonemes.split()]


def phoneme_edit_distance(a_phones, b_phones):
    a, b = _strip_stress(a_phones), _strip_stress(b_phones)
    la, lb = len(a), len(b)
    if abs(la - lb) > MAX_DIST + 1:
        return MAX_DIST + 1  # short-circuit, exact value not needed beyond threshold
    prev = list(range(lb + 1))
    for i, pa in enumerate(a, start=1):
        cur = [i] + [0] * lb
        for j, pb in enumerate(b, start=1):
            cost = 0 if pa == pb else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev = cur
    return prev[-1]


def bigram_index(entries):
    index = {}
    for hid, variant_idx, phonemes, stress in entries:
        tokens = _strip_stress(phonemes)
        for i in range(len(tokens) - 1):
            index.setdefault((tokens[i], tokens[i + 1]), set()).add((hid, variant_idx))
    return index


def run(con, out_con, target_hid_spelling):
    master_hids = {r[0] for r in con.execute("SELECT headword_id FROM s7b.master_pool WHERE included=1")}
    all_entries = con.execute("""
        SELECT hm.headword_id, ce.variant_index, ce.phonemes, ce.stress_pattern
        FROM s5b.headword_cmudict_matches hm JOIN s5b.cmudict_entries ce ON ce.id = hm.cmudict_id
        WHERE hm.match_method='exact_spelling'
    """).fetchall()
    entries_by_hid = {}
    for hid, vidx, ph, st in all_entries:
        if hid in master_hids:
            entries_by_hid.setdefault(hid, []).append((vidx, ph, st))

    index = bigram_index([(hid, vidx, ph, st) for hid, variants in entries_by_hid.items()
                           for vidx, ph, st in variants])

    spelling_by_hid = {h: s for h, s in con.execute(
        "SELECT headword_id, spelling FROM s7b.master_pool")}

    rows = []
    seen_pairs = set()
    no_pronunciation = []
    for t_hid, t_spelling in target_hid_spelling.items():
        if t_hid not in entries_by_hid:
            no_pronunciation.append(t_spelling)
            continue
        for t_vidx, t_ph, t_st in entries_by_hid[t_hid]:
            t_tokens = _strip_stress(t_ph)
            candidates = set()
            for i in range(len(t_tokens) - 1):
                candidates |= index.get((t_tokens[i], t_tokens[i + 1]), set())
            for c_hid, c_vidx in candidates:
                if c_hid == t_hid:
                    continue
                c_variant = next((v for v in entries_by_hid[c_hid] if v[0] == c_vidx), None)
                if not c_variant:
                    continue
                c_ph, c_st = c_variant[1], c_variant[2]
                pair_key = tuple(sorted((f'{t_hid}#{t_vidx}', f'{c_hid}#{c_vidx}')))
                if pair_key in seen_pairs:
                    continue
                seen_pairs.add(pair_key)
                dist = phoneme_edit_distance(t_ph, c_ph)
                if dist > MAX_DIST:
                    continue
                relation = 'identical' if dist == 0 else 'similar'
                a_key, b_key = pair_key
                a_hid, a_vidx = a_key.split('#')
                b_hid, b_vidx = b_key.split('#')
                a_ph, a_st = (t_ph, t_st) if a_hid == t_hid else (c_ph, c_st)
                b_ph, b_st = (c_ph, c_st) if a_hid == t_hid else (t_ph, t_st)
                rows.append((a_hid, b_hid, spelling_by_hid.get(a_hid, ''), spelling_by_hid.get(b_hid, ''),
                             a_ph, b_ph, dist, _syllable_count(a_ph), _syllable_count(b_ph),
                             a_st, b_st, relation,
                             f'variant_a={a_vidx}, variant_b={b_vidx}, phoneme_edit_distance={dist}'))

    db_rows = [(_id('pron', *r[:2], r[4], r[5]),) + r for r in rows]
    out_con.executemany('INSERT OR IGNORE INTO pronunciation_confusion VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()
    return {'candidates_found': len(rows), 'identical': sum(1 for r in rows if r[11] == 'identical'),
            'similar': sum(1 for r in rows if r[11] == 'similar'),
            'no_pronunciation_data_excluded': no_pronunciation}


if __name__ == '__main__':
    import argparse
    import schema
    from pathlib import Path
    import wordlist
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    hid_map = (wordlist.pilot50_spelling_to_hid(con) if args.phase == 'pilot_50'
               else wordlist.beta600_v2_spelling_to_hid(con))
    target_hid_spelling = {h: s for s, h in hid_map.items()}
    rep = run(con, out_con, target_hid_spelling)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
