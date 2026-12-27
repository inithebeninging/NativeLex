"""Stage 9 section 7: sense status classification. Automatic disambiguation is explicitly NOT
treated as human review -- 'editorial_verified' can only be set from sense_gold_review rows
that actually have a human_correct_sense_id filled in (currently none, since that review is
still pending human annotation -- reported honestly as 0, not fabricated).
"""
import json
import re

import connect


def run(con, out_con):
    dict_grounded = set()
    for hid, sid in con.execute(
            "SELECT headword_id, id FROM s5b.headword_dictionary_senses_v2 "
            "WHERE match_method='exact_lemma' AND register_tags_suppressed=0"):
        dict_grounded.add((hid, f'wn::{sid}'))

    gram_patterns = [re.compile(p, re.IGNORECASE) for p in json.loads(
        (connect.ROOT / 'stage7b' / 'config' / 'vocabulary_quality_policy.json').read_text()
    )['grammatical_function_gloss_patterns']]
    for hid, sid, gloss, is_form_of in con.execute(
            "SELECT hm.headword_id, ks.id, ks.gloss, ks.is_form_of_reference FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id "
            "JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id = e.id "
            "WHERE hm.match_method='exact_word' AND e.pos != 'name'"):
        if is_form_of or (gloss and any(p.search(gloss.strip()) for p in gram_patterns)):
            continue
        dict_grounded.add((hid, f'kaikki::{sid}'))

    disambig = {}
    for hid, final_status in con.execute(
            "SELECT c.headword_id, sd.final_status FROM s7.sense_disambiguation sd "
            "JOIN s7.example_candidates c ON c.id = sd.candidate_id"):
        disambig.setdefault(hid, []).append(final_status)

    human_verified = set()
    for hid, sense_id in con.execute(
            "SELECT headword_id, human_correct_sense_id FROM s7b.sense_gold_review "
            "WHERE human_correct_sense_id IS NOT NULL"):
        human_verified.add((hid, sense_id))

    rows = []
    for hid, sid in dict_grounded:
        if (hid, sid) in human_verified:
            status, basis = 'editorial_verified', 'sense_gold_review.human_correct_sense_id 사람 입력 확인'
        else:
            statuses = disambig.get(hid, [])
            if 'confirmed' in statuses:
                status, basis = 'corpus_grounded', 'Stage7 sense_disambiguation final_status=confirmed 존재'
            elif 'sense_candidates' in statuses:
                status, basis = 'machine_inferred', 'Stage7 baseline+enhanced 합의했으나 margin/POS 조건 미충족'
            elif statuses:
                status, basis = 'review_required', 'Stage7 sense_disambiguation review_required'
            else:
                status, basis = 'dictionary_grounded', '사전 등재 확인, 코퍼스 예문 연결 없음'
        rows.append((hid, sid, status, basis))

    out_con.executemany('INSERT OR REPLACE INTO sense_status VALUES (?,?,?,?)', rows)
    out_con.commit()
    import collections
    return {'total_senses_classified': len(rows), 'by_status': dict(collections.Counter(r[2] for r in rows)),
            'human_verified_count': len(human_verified)}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
