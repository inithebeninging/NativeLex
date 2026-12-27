"""Stage 8 section 4: spelling confusion candidates. Avoids O(N^2) over the Core Pool via a
2-gram inverted index + length-bucket prefilter -- exact Levenshtein/Damerau-Levenshtein is only
computed for the reduced candidate set that already shares n-grams and a comparable length.
"""
import hashlib
import json

import connect

CFG = connect.DIST_CFG['spelling_confusion']
LEN_DELTA = CFG['length_bucket_delta']
NGRAM_N = CFG['ngram_size']
MAX_NORM_DIST = CFG['max_normalized_edit_distance_for_candidate']
MIN_LEN = CFG['min_length_for_confusion_candidate']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def ngrams(s, n=NGRAM_N):
    s = s.casefold()
    return set(s[i:i + n] for i in range(max(0, len(s) - n + 1)))


def levenshtein(a, b):
    a, b = a.casefold(), b.casefold()
    if a == b:
        return 0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        cur = [i] + [0] * len(b)
        for j, cb in enumerate(b, start=1):
            cost = 0 if ca == cb else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev = cur
    return prev[-1]


def damerau_levenshtein(a, b):
    a, b = a.casefold(), b.casefold()
    la, lb = len(a), len(b)
    d = [[0] * (lb + 1) for _ in range(la + 1)]
    for i in range(la + 1):
        d[i][0] = i
    for j in range(lb + 1):
        d[0][j] = j
    for i in range(1, la + 1):
        for j in range(1, lb + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                d[i][j] = min(d[i][j], d[i - 2][j - 2] + 1)
    return d[la][lb]


def common_prefix_len(a, b):
    n = 0
    for ca, cb in zip(a.casefold(), b.casefold()):
        if ca != cb:
            break
        n += 1
    return n


def common_suffix_len(a, b):
    return common_prefix_len(a[::-1], b[::-1])


def build_ngram_index(spellings_by_hid):
    index = {}
    for hid, spelling in spellings_by_hid.items():
        for g in ngrams(spelling):
            index.setdefault(g, set()).add(hid)
    return index


def run(con, out_con, target_hid_spelling):
    master = con.execute("SELECT headword_id, spelling FROM s7b.master_pool WHERE included=1").fetchall()
    spellings_by_hid = {h: s for h, s in master if len(s) >= MIN_LEN}
    index = build_ngram_index(spellings_by_hid)

    base_of = dict(con.execute('SELECT headword_id, base_headword_id FROM inflection_v2'))

    rows = []
    seen_pairs = set()
    for t_hid, t_spelling in target_hid_spelling.items():
        if t_hid not in spellings_by_hid:
            spellings_by_hid[t_hid] = t_spelling
        t_grams = ngrams(t_spelling)
        candidate_ids = set()
        for g in t_grams:
            candidate_ids |= index.get(g, set())
        candidate_ids.discard(t_hid)

        for c_hid in candidate_ids:
            c_spelling = spellings_by_hid[c_hid]
            if abs(len(c_spelling) - len(t_spelling)) > LEN_DELTA:
                continue
            pair_key = tuple(sorted((t_hid, c_hid)))
            if pair_key in seen_pairs:
                continue
            seen_pairs.add(pair_key)

            lev = levenshtein(t_spelling, c_spelling)
            maxlen = max(len(t_spelling), len(c_spelling))
            norm = lev / maxlen if maxlen else 0
            if norm > MAX_NORM_DIST:
                continue
            dam = damerau_levenshtein(t_spelling, c_spelling)
            c_grams = ngrams(c_spelling)
            jac = len(t_grams & c_grams) / len(t_grams | c_grams) if (t_grams | c_grams) else 0
            is_infl_pair = int(base_of.get(t_hid) == base_of.get(c_hid) and base_of.get(t_hid) is not None
                                 or base_of.get(t_hid) == c_hid or base_of.get(c_hid) == t_hid)
            status = 'excluded_pure_inflection' if is_infl_pair else 'confusion_candidate'
            a_hid, b_hid = pair_key
            a_sp, b_sp = (t_spelling, c_spelling) if a_hid == t_hid else (c_spelling, t_spelling)
            rows.append((a_hid, b_hid, a_sp, b_sp, lev, dam, norm, jac,
                          common_prefix_len(a_sp, b_sp), common_suffix_len(a_sp, b_sp),
                          abs(len(a_sp) - len(b_sp)), is_infl_pair, status))

    db_rows = [(_id('spell', r[0], r[1]),) + r for r in rows]
    out_con.executemany('INSERT OR IGNORE INTO spelling_confusion VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()
    return {'candidates_found': len(rows),
            'excluded_as_pure_inflection': sum(1 for r in rows if r[11]),
            'index_ngrams': len(index)}


def check_representative_pairs(out_con):
    pairs = connect.DIST_CFG['spelling_confusion']['representative_test_pairs']
    con = connect.connect()
    out = []
    for a, b in pairs:
        ha = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (a,)).fetchone()
        hb = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (b,)).fetchone()
        if not (ha and hb):
            out.append((a, b, 'headword 없음'))
            continue
        key = tuple(sorted((ha[0], hb[0])))
        row = out_con.execute('SELECT levenshtein, normalized_distance, status FROM spelling_confusion '
                                'WHERE headword_id_a=? AND headword_id_b=?', key).fetchone()
        out.append((a, b, row))
    con.close()
    return out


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
    rep['representative_pairs'] = check_representative_pairs(out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))
