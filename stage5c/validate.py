"""Stage 5C validation + required CSV/JSONL deliverables. Read-only against Stage 5B (via
ATTACH) and Stage 5C's own output; writes only into stage5c/output/.
"""
import csv
import hashlib
import json
import sqlite3
from pathlib import Path

STAGE5B_DB = Path('../stage5b/output/nativelex_stage5b.sqlite')
DB_PATH = Path('output/nativelex_learning_pools.sqlite')
OUT = Path('output')


def sha256_of(path):
    digest = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def section(title):
    print('\n' + '=' * 70)
    print(title)
    print('=' * 70)


def export_pool_csv(con, pool, filename, fields_sql):
    rows = con.execute(f"""
        SELECT h.spelling, pp.detail, pp.basis, de.public_distribution_eligible {fields_sql}
        FROM primary_pool pp
        JOIN s5b.stage4_headwords h ON h.id = pp.headword_id
        LEFT JOIN distribution_eligibility de ON de.headword_id = pp.headword_id
        WHERE pp.pool = ?
        ORDER BY h.spelling
    """, (pool,)).fetchall()
    with (OUT / filename).open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'detail', 'basis', 'public_distribution_eligible'])
        w.writerows(rows)
    return len(rows)


def main():
    before5b = sha256_of(STAGE5B_DB)
    con = sqlite3.connect(f'file:{DB_PATH.resolve()}?mode=ro', uri=True)
    con.execute(f"ATTACH DATABASE 'file:{STAGE5B_DB.resolve()}?mode=ro' AS s5b")
    report = {}

    section('1. Stage5B 원본 DB 변경 여부')
    unchanged = sha256_of(STAGE5B_DB) == before5b
    print('Stage5B DB 변경 없음:', unchanged)
    report['stage5b_unchanged'] = unchanged

    section('2. 정제 전후 단어 수')
    total_hw = con.execute('SELECT COUNT(*) FROM s5b.stage4_headwords').fetchone()[0]
    primary_total = con.execute('SELECT COUNT(*) FROM primary_pool').fetchone()[0]
    print(f'Stage1 원본 표기 수(정제 전): 101,715 (고정)')
    print(f'Stage5C 표제어 수(정제 후에도 전부 보존): {total_hw}')
    print(f'primary_pool 판정 행 수: {primary_total}')
    assert total_hw == 101715 == primary_total
    report['word_counts'] = {'before': 101715, 'after_preserved': total_hw, 'primary_pool_rows': primary_total}

    section('3. 독립적인 원형 표제어 수 (활용형 제외)')
    non_inflected_or_independent = con.execute(
        "SELECT COUNT(*) FROM s5b.stage4_headwords h WHERE h.id NOT IN "
        "(SELECT headword_id FROM inflection_v2 WHERE is_inflected_surface_form=1 AND has_independent_sense=0)"
    ).fetchone()[0]
    pure_inflection_only = total_hw - non_inflected_or_independent
    print(f'독립 의미 없는 순수 활용형(기본형에 종속): {pure_inflection_only}')
    print(f'그 외 (원형 또는 독립 의미 보유 활용형): {non_inflected_or_independent}')
    report['independent_lemma_headwords'] = non_inflected_or_independent
    report['pure_inflection_only_headwords'] = pure_inflection_only

    section('4. 풀별 분류 결과 및 중복 여부')
    pool_counts = con.execute(
        'SELECT pool, granularity, COUNT(*) FROM pool_membership GROUP BY 1,2 ORDER BY 1,2').fetchall()
    for p, g, c in pool_counts:
        print(f'  {p:24s} [{g:8s}] {c:7d}')
    dup_primary = con.execute(
        'SELECT headword_id, COUNT(*) c FROM primary_pool GROUP BY 1 HAVING c>1').fetchall()
    print(f'\nprimary_pool 중복(동일 headword 2개 이상 행): {len(dup_primary)}건')
    report['pool_counts'] = [{'pool': p, 'granularity': g, 'count': c} for p, g, c in pool_counts]
    report['primary_pool_duplicates'] = len(dup_primary)

    section('5. 기초 어휘 기본 의미 제외 결과')
    foundation_total = con.execute('SELECT COUNT(*) FROM foundation_basis WHERE is_foundation=1').fetchone()[0]
    foundation_pool_hw = con.execute("SELECT COUNT(*) FROM primary_pool WHERE pool='Foundation Pool'").fetchone()[0]
    adv_sense_hw = con.execute(
        "SELECT COUNT(DISTINCT headword_id) FROM pool_membership WHERE pool='Advanced Sense Pool'").fetchone()[0]
    print(f'기초 어휘(C∪D) 전체: {foundation_total}')
    print(f'  -> Foundation Pool(기본 의미만, primary): {foundation_pool_hw}')
    print(f'  -> Advanced Sense Pool에 걸친 기초 어휘(기본+심화 공존, 중복집계 아님, 별도 표기): {adv_sense_hw}')
    report['foundation_exclusion'] = {'foundation_total': foundation_total,
                                       'foundation_pool_primary': foundation_pool_hw,
                                       'also_in_advanced_sense_pool': adv_sense_hw}

    section('6. 독립 의미 활용형 판정 결과')
    infl_stats = con.execute(
        "SELECT is_inflected_surface_form, has_independent_sense, COUNT(*) FROM inflection_v2 "
        "GROUP BY 1,2").fetchall()
    for a, b, c in infl_stats:
        print(f'  inflected={a} independent={b}: {c}')
    report['inflection_breakdown'] = [{'inflected': a, 'independent': b, 'count': c} for a, b, c in infl_stats]

    section('7. Core Learning Pool 규모')
    core = con.execute("SELECT COUNT(*) FROM primary_pool WHERE pool='Core Learning Pool'").fetchone()[0]
    core_pos_units = con.execute("""
        SELECT COUNT(*) FROM (
          SELECT hm.headword_id, s.standardized_pos FROM primary_pool pp
          JOIN s5b.headword_dictionary_senses_v2 s ON s.headword_id = pp.headword_id AND s.register_tags_suppressed=0
          JOIN primary_pool hm ON hm.headword_id = pp.headword_id
          WHERE pp.pool='Core Learning Pool' GROUP BY hm.headword_id, s.standardized_pos)""").fetchone()[0]
    core_sense_units = con.execute("""
        SELECT COUNT(*) FROM s5b.headword_dictionary_senses_v2 s
        JOIN primary_pool pp ON pp.headword_id = s.headword_id
        WHERE pp.pool='Core Learning Pool' AND s.register_tags_suppressed=0""").fetchone()[0]
    expr_count = con.execute('SELECT COUNT(*) FROM s5b.kaikki_multiword_entries').fetchone()[0]
    print(f'Core Learning Pool 표제어(순수 단어) 수: {core}  (목표 20,000+ {"달성" if core>=20000 else "미달"})')
    print(f'  품사별 학습단위 수(표제어x품사 조합): {core_pos_units}')
    print(f'  의미별 학습단위 수(WordNet 센스): {core_sense_units}')
    print(f'표현(Expression) 풀 — 구동사/다중단어 후보: {expr_count}')
    report['core_learning_pool'] = {'headwords': core, 'pos_units': core_pos_units,
                                     'sense_units': core_sense_units, 'expression_pool': expr_count}

    section('8. 공개 배포 가능 vs 로컬 연구용')
    elig = con.execute('SELECT public_distribution_eligible, COUNT(*) FROM distribution_eligibility GROUP BY 1').fetchall()
    for e, c in elig:
        print(f'  public_distribution_eligible={e}: {c}')
    core_eligible = con.execute("""
        SELECT de.public_distribution_eligible, COUNT(*) FROM primary_pool pp
        JOIN distribution_eligibility de ON de.headword_id=pp.headword_id
        WHERE pp.pool='Core Learning Pool' GROUP BY 1""").fetchall()
    print('  Core Learning Pool 내부 분포:', core_eligible)
    report['distribution_split'] = {str(e): c for e, c in elig}
    report['core_learning_distribution_split'] = {str(e): c for e, c in core_eligible}

    section('9. 풀별 CSV 내보내기')
    export_pool_csv(con, 'Core Learning Pool', 'core_learning_pool.csv', '')
    export_pool_csv(con, 'Foundation Pool', 'foundation_pool.csv', '')
    export_pool_csv(con, 'Specialized Pool', 'specialized_pool.csv', '')
    export_pool_csv(con, 'Rare Pool', 'rare_pool.csv', '')
    export_pool_csv(con, 'Unresolved Pool', 'unresolved_pool.csv', '')
    export_pool_csv(con, 'Excluded Pool', 'excluded_candidates.csv', '')
    adv_rows = con.execute("""
        SELECT h.spelling, pm.sense_ref, pm.basis FROM pool_membership pm
        JOIN s5b.stage4_headwords h ON h.id = pm.headword_id
        WHERE pm.pool='Advanced Sense Pool' ORDER BY h.spelling""").fetchall()
    with (OUT / 'advanced_sense_candidates.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'sense_ref', 'basis'])
        w.writerows(adv_rows)
    print('9개 CSV 중 6개 + advanced_sense_candidates.csv 작성 완료')

    section('10. Pilot 50 및 Beta 600 CSV/JSONL 내보내기')
    pilot_rows = con.execute('SELECT * FROM pilot_50 ORDER BY category, spelling').fetchall()
    pilot_cols = [d[0] for d in con.execute('SELECT * FROM pilot_50 LIMIT 0').description]
    with (OUT / 'pilot_50.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(pilot_cols)
        w.writerows(pilot_rows)
    with (OUT / 'pilot_50.jsonl').open('w', encoding='utf-8') as f:
        for row in pilot_rows:
            f.write(json.dumps(dict(zip(pilot_cols, row)), ensure_ascii=False) + '\n')
    print(f'pilot_50.csv / pilot_50.jsonl 작성 완료 ({len(pilot_rows)}개)')

    beta_rows = con.execute('SELECT * FROM beta_600_candidates ORDER BY provisional_rank').fetchall()
    beta_cols = [d[0] for d in con.execute('SELECT * FROM beta_600_candidates LIMIT 0').description]
    with (OUT / 'beta_600_candidates.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(beta_cols)
        w.writerows(beta_rows)
    print(f'beta_600_candidates.csv 작성 완료 ({len(beta_rows)}개)')

    (OUT / 'classification_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    section('검증 완료')


if __name__ == '__main__':
    main()
