"""Stage 7B section 3/4: corrected has_independent_sense. Excludes WordNet match_method in
(exact_form, stage4_lemma_bridge, casefold_candidate) from the 'this headword has its OWN
dictionary senses' count -- only exact_lemma counts. Supplements Kaikki's is_form_of_reference
with a grammatical-function gloss-pattern check (root_cause_1b). Borrowed/bridged senses are
NOT deleted -- they stay queryable for dictionary lookup/search, they just no longer justify
promoting the surface form itself to an independent Core Learning Pool headword.
"""
import hashlib
import json
import re

import connect

CFG = connect.CFG
GRAM_PATTERNS = [re.compile(p, re.IGNORECASE) for p in CFG['grammatical_function_gloss_patterns']]


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _is_grammatical_gloss(gloss):
    return bool(gloss) and any(p.search(gloss.strip()) for p in GRAM_PATTERNS)


def run(con, out_con):
    wn_exact_lemma = {}
    wn_excluded = {}
    for hid, method in con.execute(
            "SELECT headword_id, match_method FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        if method == 'exact_lemma':
            wn_exact_lemma[hid] = wn_exact_lemma.get(hid, 0) + 1
        else:
            wn_excluded[hid] = wn_excluded.get(hid, 0) + 1

    kaikki_real_v2 = {}
    kaikki_gram_excluded = {}
    for hid, gloss, is_form_of in con.execute(
            "SELECT hm.headword_id, ks.gloss, ks.is_form_of_reference FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id=hm.kaikki_entry_id "
            "JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id=e.id "
            "WHERE hm.match_method='exact_word' AND e.pos != 'name'"):
        if is_form_of:
            continue
        if _is_grammatical_gloss(gloss):
            kaikki_gram_excluded[hid] = kaikki_gram_excluded.get(hid, 0) + 1
        else:
            kaikki_real_v2[hid] = kaikki_real_v2.get(hid, 0) + 1

    old_has_ind = dict(con.execute('SELECT headword_id, has_independent_sense FROM inflection_v2'))
    all_hids = [r[0] for r in con.execute('SELECT id FROM s5b.stage4_headwords')]

    rows = []
    changed = 0
    for hid in all_hids:
        wn_c = wn_exact_lemma.get(hid, 0)
        wn_excl = wn_excluded.get(hid, 0)
        kk_c = kaikki_real_v2.get(hid, 0)
        kk_gram = kaikki_gram_excluded.get(hid, 0)
        has_ind_v2 = int(wn_c > 0 or kk_c > 0)
        old = old_has_ind.get(hid)
        is_changed = int(old is not None and old != has_ind_v2)
        if is_changed:
            changed += 1
        basis = (f'WordNet exact_lemma={wn_c}(제외된 exact_form/bridge/casefold={wn_excl}), '
                 f'Kaikki 실질의미={kk_c}(문법설명으로 제외={kk_gram})')
        rows.append((hid, wn_c, wn_excl, kk_c, kk_gram, has_ind_v2, basis, is_changed))

    out_con.executemany(
        'INSERT OR REPLACE INTO corrected_independent_sense VALUES (?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'total_headwords': len(all_hids), 'has_independent_sense_v2_true': sum(r[5] for r in rows),
            'changed_from_v1': changed}


def check_boundary_cases(con, out_con, words):
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords WHERE spelling IN (%s)'
                                        % ','.join('?' * len(words)), words))
    out = {}
    for w in words:
        hid = spelling_to_hid.get(w)
        if not hid:
            out[w] = 'headword 없음'
            continue
        row = out_con.execute(
            'SELECT wn_exact_lemma_count, kaikki_real_sense_count_v2, has_independent_sense_v2, basis '
            'FROM corrected_independent_sense WHERE headword_id=?', (hid,)).fetchone()
        old = con.execute('SELECT is_inflected_surface_form, has_independent_sense, base_spelling '
                           'FROM inflection_v2 WHERE headword_id=?', (hid,)).fetchone()
        out[w] = {'hid': hid[:10], 'v1_is_inflected': old[0] if old else None,
                   'v1_has_independent': old[1] if old else None, 'v1_base': old[2] if old else None,
                   'v2_wn_exact_lemma': row[0], 'v2_kaikki_real': row[1], 'v2_has_independent': row[2],
                   'v2_basis': row[3]}
    return out


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    boundary = check_boundary_cases(con, out_con, ['building', 'running', 'interest', 'interested',
                                                     'interesting', 'works', 'goods', 'means', 'better',
                                                     'left', 'found'])
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    print(json.dumps(boundary, ensure_ascii=False, indent=2))
