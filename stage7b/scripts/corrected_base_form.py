"""Stage 7B section 4 (base-form fix, root_cause_3): when a surface form is registered as an
inflection of multiple different lemmas in Kaikki's forms table, prefer whichever candidate is
itself an NGSL-core/COCA-top3000 word (i.e. actually common) over row-order accidents that favor
rare dialectal spellings ('had'->'got', 'did'->'de')."""
import json

import connect


def run(con, out_con):
    rows = con.execute("""
        SELECT f.form, e.word, f.tags_json FROM s5b.kaikki_forms f
        JOIN s5b.kaikki_entries e ON e.id = f.kaikki_entry_id WHERE e.pos != 'name'
    """).fetchall()
    import collections
    by_form = collections.defaultdict(list)
    for form, word, tags_json in rows:
        if form != word:
            by_form[form].append((word, json.loads(tags_json)))

    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    foundation = {r[0] for r in con.execute('SELECT headword_id FROM foundation_basis WHERE is_foundation=1')}

    old_base = dict(con.execute('SELECT headword_id, base_spelling FROM inflection_v2'))

    out_rows = []
    changed = 0
    for form, candidates in by_form.items():
        form_hid = spelling_to_hid.get(form)
        if not form_hid:
            continue
        distinct_words = {w for w, _ in candidates}
        if len(distinct_words) <= 1:
            continue  # unambiguous, nothing to fix

        def is_common(word):
            hid = spelling_to_hid.get(word)
            return bool(hid and hid in foundation)

        # group by candidate word, count grammatical tags per candidate
        tag_count = collections.Counter()
        for w, tags in candidates:
            tag_count[w] += len(tags)

        common_candidates = [w for w in distinct_words if is_common(w)]
        if common_candidates:
            best = max(common_candidates, key=lambda w: tag_count[w])
            method = 'ngsl_coca_common_candidate_preferred'
        else:
            best = candidates[0][0]  # fallback: first row as before
            method = 'fallback_first_row_no_common_candidate'

        old = old_base.get(form_hid)
        is_changed = int(old is not None and old != best)
        if is_changed:
            changed += 1
        out_rows.append((form_hid, old, best, method, is_changed))

    out_con.executemany('INSERT OR REPLACE INTO corrected_base_form VALUES (?,?,?,?,?)', out_rows)
    out_con.commit()
    return {'ambiguous_forms_processed': len(out_rows), 'changed_from_v1': changed}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    sample = out_con.execute(
        "SELECT cbf.headword_id, base_spelling_v1, base_spelling_v2, resolution_method FROM corrected_base_form cbf "
        "WHERE changed_from_v1=1 LIMIT 10").fetchall()
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    print('sample changed:', sample)
