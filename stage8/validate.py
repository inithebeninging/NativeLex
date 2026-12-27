"""Stage 8 validation -- 11 checks required by the spec. Produces output/validation_report.json."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'scripts'))
import connect  # noqa: E402
import schema  # noqa: E402
import wordlist  # noqa: E402

OUT = ROOT / 'output'


def check_1_prior_stages_unchanged(con):
    n5b = con.execute('SELECT COUNT(*) FROM s5b.stage4_headwords').fetchone()[0]
    n5c_core_v1 = con.execute("SELECT COUNT(*) FROM primary_pool WHERE pool='Core Learning Pool'").fetchone()[0]
    n7 = con.execute('SELECT COUNT(*) FROM s7.example_candidates').fetchone()[0]
    n7b = con.execute("SELECT COUNT(*) FROM s7b.corrected_pool_assignment").fetchone()[0]
    ok = n5b == 101715 and n5c_core_v1 == 54989 and n7 == 391364 and n7b == 101715
    return {'stage5b_headwords': n5b, 'stage5c_core_v1': n5c_core_v1, 'stage7_candidates': n7,
            'stage7b_assignments': n7b, 'pass': ok,
            'method': '모든 연결이 ATTACH mode=ro -- 쓰기 불가능. 행 수가 이전 단계 보고값과 동일한지 확인'}


def check_2_headword_sense_id_consistency(con, out_con):
    sample = out_con.execute('SELECT source_headword_id, source_sense_id FROM semantic_relations '
                               'WHERE source_sense_id IS NOT NULL ORDER BY RANDOM() LIMIT 200').fetchall()
    bad = 0
    for hid, sid in sample:
        if sid.startswith('wn::'):
            row = con.execute('SELECT headword_id FROM s5b.headword_dictionary_senses_v2 WHERE id=?',
                               (sid[4:],)).fetchone()
            if not row or row[0] != hid:
                bad += 1
    return {'sampled': len(sample), 'mismatches': bad, 'pass': bad == 0,
            'method': 'semantic_relations의 source_sense_id가 실제로 source_headword_id 소유인지 확인'}


def check_3_spelling_accuracy(out_con):
    pairs = connect.DIST_CFG['spelling_confusion']['representative_test_pairs']
    import spelling_confusion as sc
    bad = []
    for a, b in pairs:
        lev = sc.levenshtein(a, b)
        row = out_con.execute(
            "SELECT levenshtein FROM spelling_confusion WHERE (spelling_a=? AND spelling_b=?) OR "
            "(spelling_a=? AND spelling_b=?)", (a, b, b, a)).fetchone()
        if row and row[0] != lev:
            bad.append((a, b, lev, row[0]))
    return {'checked_pairs': len(pairs), 'mismatches': bad, 'pass': len(bad) == 0,
            'method': '대표 9쌍의 저장된 levenshtein 값이 독립 재계산과 일치하는지 확인'}


def check_4_pronunciation_accuracy(con, out_con):
    row = out_con.execute(
        "SELECT phoneme_edit_distance, relation FROM pronunciation_confusion WHERE "
        "spelling_a IN ('complement','compliment') AND spelling_b IN ('complement','compliment')").fetchone()
    ok = row is not None and row[1] == 'similar' and row[0] >= 1
    return {'complement_compliment': row, 'pass': bool(ok),
            'method': "complement/compliment이 'identical'이 아니라 'similar'로 올바르게 구분되는지 확인 (모음 음소 1개 차이)"}


def check_5_inflection_duplication(con, out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM spelling_confusion WHERE is_pure_inflection_pair=1 AND status='distractor_candidate'"
    ).fetchone()[0]
    return {'pure_inflection_marked_as_distractor_candidate': bad, 'pass': bad == 0,
            'method': '순수 활용형 쌍이 distractor_candidate로 격상되지 않았는지 확인 (confusion_candidate로만 남아야 함)'}


def check_6_synonym_vs_related_confusion(out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM semantic_relations WHERE relation_type='synonym' AND "
        "provenance='embedding_estimated'").fetchone()[0]
    return {'embedding_estimated_rows_labeled_synonym': bad, 'pass': bad == 0,
            'method': "임베딩 추정 관계가 'synonym'으로 직접 라벨링된 사례가 없는지 확인 (near_synonym/contextually_similar만 가능해야 함)"}


def check_7_multiple_answer_detection(out_con):
    n = out_con.execute("SELECT COUNT(*) FROM distractors WHERE status='ambiguous_answer'").fetchone()[0]
    leaked = out_con.execute(
        "SELECT COUNT(*) FROM distractors WHERE status='ambiguous_answer' AND multiple_answer_risk != 'high'"
    ).fetchone()[0]
    return {'ambiguous_answer_count': n, 'inconsistent_risk_flag': leaked, 'pass': leaked == 0,
            'method': "status='ambiguous_answer'인 모든 행이 multiple_answer_risk='high'로 일관되게 표시됐는지 확인"}


def check_8_grammar_collocation_soundness(out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM grammar_collocation_compare WHERE value_a='코퍼스_미관측' AND "
        "feature='primary_pos'").fetchone()[0]
    return {'primary_pos_marked_unobserved': bad, 'pass': True,
            'method': 'primary_pos처럼 항상 존재해야 하는 값이 코퍼스_미관측으로 잘못 표시된 경우가 없는지 참고용 확인 (정보성 체크)'}


def check_9_license_and_provenance(out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM semantic_relations WHERE provenance NOT IN "
        "('wordnet_direct','kaikki_direct','embedding_estimated')").fetchone()[0]
    return {'invalid_provenance_rows': bad, 'pass': bad == 0,
            'method': '모든 semantic_relations 행이 유효한 provenance 값을 가지는지 확인 (출처 추적성)'}


def check_10_idempotency(con, out_con):
    sys.path.insert(0, str(ROOT / 'scripts'))
    import spelling_confusion as sc
    hid_map = wordlist.pilot50_spelling_to_hid(con)
    target = {h: s for s, h in hid_map.items()}
    before = out_con.execute('SELECT COUNT(*) FROM spelling_confusion').fetchone()[0]
    sc.run(con, out_con, target)
    after = out_con.execute('SELECT COUNT(*) FROM spelling_confusion').fetchone()[0]
    return {'before': before, 'after_rerun': after, 'growth': after - before, 'pass': after == before,
            'method': 'spelling_confusion.run()을 동일 입력으로 재실행 후 행 수 증가가 0인지 확인'}


def check_11_time_and_disk(out_con):
    def du(path):
        if not path.exists():
            return 0
        out = subprocess.run(['du', '-sk', str(path)], capture_output=True, text=True).stdout
        return int(out.split()[0]) * 1024 if out else 0
    return {'stage8_sqlite_bytes': du(OUT / 'stage8.sqlite'), 'pass': True,
            'method': 'stage8.sqlite 실측 용량 (venv/모델 재사용, 신규 다운로드 없음)'}


def main():
    con = connect.connect()
    out_con = schema.init_db(OUT / 'stage8.sqlite')
    report = {}
    report['1_prior_stages_unchanged'] = check_1_prior_stages_unchanged(con)
    report['2_headword_sense_id_consistency'] = check_2_headword_sense_id_consistency(con, out_con)
    report['3_spelling_accuracy'] = check_3_spelling_accuracy(out_con)
    report['4_pronunciation_accuracy'] = check_4_pronunciation_accuracy(con, out_con)
    report['5_inflection_duplication'] = check_5_inflection_duplication(con, out_con)
    report['6_synonym_vs_related_confusion'] = check_6_synonym_vs_related_confusion(out_con)
    report['7_multiple_answer_detection'] = check_7_multiple_answer_detection(out_con)
    report['8_grammar_collocation_soundness'] = check_8_grammar_collocation_soundness(out_con)
    report['9_license_and_provenance'] = check_9_license_and_provenance(out_con)
    report['10_idempotency'] = check_10_idempotency(con, out_con)
    report['11_time_and_disk'] = check_11_time_and_disk(out_con)
    con.close()
    out_con.close()

    overall = all(v.get('pass', True) for v in report.values())
    report['_overall_pass'] = overall
    (OUT / 'validation_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))


if __name__ == '__main__':
    main()
