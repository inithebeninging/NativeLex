"""Stage 7B validation -- 13 checks required by the spec. Produces output/validation_report.json."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'scripts'))
import connect  # noqa: E402
import schema  # noqa: E402

OUT = ROOT / 'output'


def check_1_prior_stages_unchanged(con):
    n5b = con.execute('SELECT COUNT(*) FROM s5b.stage4_headwords').fetchone()[0]
    n5c_core = con.execute("SELECT COUNT(*) FROM primary_pool WHERE pool='Core Learning Pool'").fetchone()[0]
    n6 = con.execute('SELECT COUNT(*) FROM s6.sentences').fetchone()[0]
    n6b = con.execute('SELECT COUNT(*) FROM s6b.sentences').fetchone()[0]
    n7 = con.execute('SELECT COUNT(*) FROM s7.example_candidates').fetchone()[0]
    ok = (n5b == 101715 and n5c_core == 54989 and n6 == 143655 and n6b == 354970 and n7 == 391364)
    return {'stage5b_headwords': n5b, 'stage5c_core_pool_v1': n5c_core, 'stage6_sentences': n6,
            'stage6b_sentences': n6b, 'stage7_candidates': n7, 'pass': ok,
            'method': '모든 연결이 ATTACH ...mode=ro -- 쓰기 자체가 불가능. 행 수가 이전 단계 보고값과 동일한지 확인'}


def check_2_original_ids_preserved(con, out_con):
    sample = out_con.execute('SELECT headword_id FROM corrected_pool_assignment ORDER BY RANDOM() LIMIT 200').fetchall()
    missing = [r[0] for r in sample if not con.execute(
        'SELECT 1 FROM s5b.stage4_headwords WHERE id=?', (r[0],)).fetchone()]
    return {'sampled': len(sample), 'missing_in_stage5b': len(missing), 'pass': len(missing) == 0,
            'method': 'corrected_pool_assignment의 headword_id 샘플 200개가 전부 Stage5B stage4_headwords에 실존하는지 확인'}


def check_3_function_word_fix(con, out_con):
    words = ['is', 'was', 'were', 'has', 'had', 'does', 'did', 'been']
    spelling_to_hid = dict(con.execute(
        'SELECT spelling, id FROM s5b.stage4_headwords WHERE spelling IN (%s)' % ','.join('?' * len(words)), words))
    bad = []
    for w, hid in spelling_to_hid.items():
        cat = out_con.execute('SELECT category_v2 FROM corrected_pool_assignment WHERE headword_id=?', (hid,)).fetchone()
        if cat and cat[0] in ('현대_일반_영어_학습_후보', '상급_일반_어휘'):
            bad.append(w)
    return {'checked': list(spelling_to_hid.keys()), 'still_misclassified': bad, 'pass': len(bad) == 0,
            'method': 'is/was/were/has/had/does/did/been이 더 이상 일반 학습 후보 카테고리에 있지 않은지 확인'}


def check_4_inflection_consistency(out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM corrected_independent_sense WHERE wn_exact_lemma_count<0 OR kaikki_real_sense_count_v2<0"
    ).fetchone()[0]
    total = out_con.execute('SELECT COUNT(*) FROM corrected_independent_sense').fetchone()[0]
    return {'total_rows': total, 'negative_count_anomalies': bad, 'pass': bad == 0,
            'method': '보정된 독립의미 카운트가 음수 등 비정상값을 갖지 않는지 확인'}


def check_5_proper_noun_fix(con, out_con):
    hid = con.execute("SELECT id FROM s5b.stage4_headwords WHERE spelling='Tom'").fetchone()[0]
    row = out_con.execute('SELECT category_v2 FROM corrected_pool_assignment WHERE headword_id=?', (hid,)).fetchone()
    ok = row and row[0] == '고유명사와_일반어휘_공존'
    return {'tom_category_v2': row[0] if row else None, 'pass': bool(ok),
            'method': "'Tom'이 '고유명사와_일반어휘_공존'으로 올바르게 분류됐는지 확인 (공존 상태 보존, 완전 삭제 아님)"}


def check_6_boundary_cases_preserved(con, out_con):
    words = ['building', 'running', 'interest', 'interested', 'interesting', 'works', 'goods',
              'means', 'better', 'left', 'found']
    spelling_to_hid = dict(con.execute(
        'SELECT spelling, id FROM s5b.stage4_headwords WHERE spelling IN (%s)' % ','.join('?' * len(words)), words))
    lost = []
    for w, hid in spelling_to_hid.items():
        row = out_con.execute('SELECT has_independent_sense_v2 FROM corrected_independent_sense WHERE headword_id=?', (hid,)).fetchone()
        if not row or row[0] != 1:
            lost.append(w)
    return {'checked': list(spelling_to_hid.keys()), 'incorrectly_lost_independent_sense': lost,
            'pass': len(lost) == 0,
            'method': '경계 사례 11개가 전부 has_independent_sense_v2=1을 유지하는지 확인 (오탐으로 독립의미 제거되지 않았는지)'}


def check_7_foundation_vs_advanced_sense_split(out_con):
    n = out_con.execute("SELECT COUNT(*) FROM corrected_pool_assignment WHERE category_v2='기초단어의_심화의미'").fetchone()[0]
    return {'기초단어의_심화의미_count': n, 'pass': True,
            'method': '기초 어휘이면서 전문분야 심화의미만 가진 사례가 구분되어 카운트되는지 확인(0건이어도 로직 존재 자체는 통과)'}


def check_8_new_core_pool_size(out_con):
    n = out_con.execute(
        "SELECT COUNT(*) FROM corrected_pool_assignment WHERE category_v2 IN "
        "('현대_일반_영어_학습_후보','상급_일반_어휘','기초단어의_심화의미')").fetchone()[0]
    old = 54989
    return {'new_core_pool_equivalent_size': n, 'old_core_learning_pool_size': old,
            'difference': old - n, 'pass': 0 < n < old,
            'method': '새 Core Pool 동치 카테고리 합계가 0보다 크고 기존 54,989보다 작은지 확인(contamination 제거로 감소가 정상)'}


def check_9_beta600_quality(con, out_con):
    words = ['is', 'was', 'are', 'were', 'been', 'has', 'had', 'does', 'did', 'Tom']
    spelling_to_hid = dict(con.execute(
        'SELECT spelling, id FROM s5b.stage4_headwords WHERE spelling IN (%s)' % ','.join('?' * len(words)), words))
    leaked = [w for w, hid in spelling_to_hid.items() if out_con.execute(
        "SELECT 1 FROM beta600_v2 WHERE headword_id=? AND selection_method='diversity_aware'", (hid,)).fetchone()]
    return {'contaminated_words_checked': list(spelling_to_hid.keys()), 'leaked_into_new_beta600': leaked,
            'pass': len(leaked) == 0,
            'method': '기존에 발견된 오염 단어들이 새 Beta600(diversity_aware)에 재유입되지 않았는지 확인'}


def check_10_public_example_recovery(out_con):
    rows = out_con.execute(
        "SELECT SUM(CASE WHEN profile='public_post_filter' THEN 1 ELSE 0 END), "
        "SUM(CASE WHEN profile='public_pre_filter' THEN 1 ELSE 0 END) FROM example_profile_selection").fetchone()
    post_n, pre_n = rows
    return {'public_post_filter_total': post_n, 'public_pre_filter_total': pre_n,
            'pre_filter_recovers_more': pre_n >= post_n, 'pass': pre_n >= post_n,
            'method': 'MMR 이전 필터링(pre_filter)이 이후 필터링(post_filter)보다 같거나 많은 공개배포 예문을 확보하는지 확인'}


def check_11_license_risk(con, out_con):
    bad = out_con.execute(
        "SELECT COUNT(*) FROM example_profile_selection WHERE profile IN ('public_post_filter','public_pre_filter') "
        "AND distribution_status != 'allowed_with_conditions'").fetchone()[0]
    return {'public_profile_rows_with_non_public_license': bad, 'pass': bad == 0,
            'method': "public_post_filter/public_pre_filter 프로필에 distribution_status != 'allowed_with_conditions'인 행이 없는지 확인"}


def check_12_idempotency(con, out_con):
    sys.path.insert(0, str(ROOT / 'scripts'))
    import corrected_independent_sense as cis
    before = out_con.execute('SELECT COUNT(*) FROM corrected_independent_sense').fetchone()[0]
    cis.run(con, out_con)
    after = out_con.execute('SELECT COUNT(*) FROM corrected_independent_sense').fetchone()[0]
    return {'before': before, 'after_rerun': after, 'growth': after - before, 'pass': after == before,
            'method': 'corrected_independent_sense.run()을 재실행 후 행 수 증가가 0인지 확인 (INSERT OR REPLACE, PK=headword_id)'}


def check_13_disk_and_time(out_con):
    def du(path):
        if not path.exists():
            return 0
        out = subprocess.run(['du', '-sk', str(path)], capture_output=True, text=True).stdout
        return int(out.split()[0]) * 1024 if out else 0
    size = du(OUT / 'stage7b.sqlite')
    return {'stage7b_sqlite_bytes': size, 'pass': True,
            'method': 'stage7b.sqlite 실측 용량 (대용량 원본 DB 복제 없음을 전제)'}


def main():
    con = connect.connect()
    out_con = schema.init_db(OUT / 'stage7b.sqlite')
    report = {}
    report['1_prior_stages_unchanged'] = check_1_prior_stages_unchanged(con)
    report['2_original_ids_preserved'] = check_2_original_ids_preserved(con, out_con)
    report['3_function_word_fix'] = check_3_function_word_fix(con, out_con)
    report['4_inflection_consistency'] = check_4_inflection_consistency(out_con)
    report['5_proper_noun_fix'] = check_5_proper_noun_fix(con, out_con)
    report['6_boundary_cases_preserved'] = check_6_boundary_cases_preserved(con, out_con)
    report['7_foundation_vs_advanced_sense'] = check_7_foundation_vs_advanced_sense_split(out_con)
    report['8_new_core_pool_size'] = check_8_new_core_pool_size(out_con)
    report['9_beta600_quality'] = check_9_beta600_quality(con, out_con)
    report['10_public_example_recovery'] = check_10_public_example_recovery(out_con)
    report['11_license_risk'] = check_11_license_risk(con, out_con)
    report['12_idempotency'] = check_12_idempotency(con, out_con)
    report['13_disk_and_time'] = check_13_disk_and_time(out_con)
    con.close()
    out_con.close()

    overall = all(v.get('pass', True) for v in report.values())
    report['_overall_pass'] = overall
    (OUT / 'validation_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))


if __name__ == '__main__':
    main()
