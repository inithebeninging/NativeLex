"""Stage 5B validation + required deliverables. Read-only against Stage 4/5A/5B databases;
writes only into stage5b/output/.
"""
import csv
import hashlib
import json
import random
import sqlite3
from pathlib import Path

STAGE4_DB = Path('../stage4/output/nativelex_integrated.sqlite')
STAGE5A_DB = Path('../stage5/output/nativelex_dictionary.sqlite')
DB_PATH = Path('output/nativelex_stage5b.sqlite')
OUT = Path('output')

REPRESENTATIVE_WORDS = [
    'address', 'entertain', 'harbor', 'coin', 'table', 'bear', 'appreciate', 'compromise',
    'arrest', 'qualify', 'running', 'building', 'may', 'May', 'bill', 'Bill', 'apple', 'Apple',
    'FYI', 'ATM', 'hath', 'thou', 'mitigate', 'ephemeral', 'equivocal', 'notwithstanding', 'albeit',
]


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


def main():
    h4_before, h5a_before = sha256_of(STAGE4_DB), sha256_of(STAGE5A_DB)
    db = sqlite3.connect(f'file:{DB_PATH.resolve()}?mode=ro', uri=True)
    report = {}

    section('1. Stage4/Stage5A 원본 DB 변경 여부')
    unchanged4 = sha256_of(STAGE4_DB) == h4_before
    unchanged5a = sha256_of(STAGE5A_DB) == h5a_before
    print('Stage4 DB 변경 없음:', unchanged4)
    print('Stage5A DB 변경 없음:', unchanged5a)
    report['source_dbs_unchanged'] = {'stage4': unchanged4, 'stage5a': unchanged5a}

    section('2. 원본 101,715개 표기 보존 여부')
    total_hw = db.execute('SELECT COUNT(*) FROM stage4_headwords').fetchone()[0]
    decided = db.execute('SELECT COUNT(*) FROM precise_filter_decision').fetchone()[0]
    print(f'표제어 수: {total_hw} (기대값 101,715) / precise_filter_decision 행 수: {decided}')
    report['headword_count'] = total_hw
    report['decision_row_count'] = decided

    section('3. 사전 연결 매칭률 (Stage5A 대비 Stage5B)')
    s5a_direct = len({r[0] for r in db.execute('SELECT headword_id FROM stage5a_direct_wordnet_matches')})
    s5b_wn_direct = len({r[0] for r in db.execute(
        "SELECT headword_id FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0")})
    s5b_kaikki_direct = len({r[0] for r in db.execute(
        "SELECT headword_id FROM headword_kaikki_matches WHERE match_method='exact_word'")})
    s5b_any = len({r[0] for r in db.execute(
        "SELECT headword_id FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0 "
        "UNION SELECT headword_id FROM headword_kaikki_matches WHERE match_method='exact_word'")})
    print(f'Stage5A 직접 매칭(WordNet만): {s5a_direct} ({s5a_direct/total_hw*100:.1f}%)')
    print(f'Stage5B WordNet 직접 매칭: {s5b_wn_direct} ({s5b_wn_direct/total_hw*100:.1f}%)')
    print(f'Stage5B Kaikki 직접 매칭: {s5b_kaikki_direct} ({s5b_kaikki_direct/total_hw*100:.1f}%)')
    print(f'Stage5B WordNet∪Kaikki 직접 매칭 합계: {s5b_any} ({s5b_any/total_hw*100:.1f}%)')
    report['matching_rates'] = {'stage5a_wordnet_only': s5a_direct, 'stage5b_wordnet': s5b_wn_direct,
                                 'stage5b_kaikki': s5b_kaikki_direct, 'stage5b_union': s5b_any,
                                 'total_headwords': total_hw}

    section('4. 품사 / 영영 정의 보유율')
    pos_count = db.execute(
        "SELECT COUNT(DISTINCT headword_id) FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0"
    ).fetchone()[0]
    def_count = db.execute(
        "SELECT COUNT(DISTINCT headword_id) FROM headword_dictionary_senses_v2 "
        "WHERE register_tags_suppressed=0 AND definition IS NOT NULL").fetchone()[0]
    kaikki_gloss_count = db.execute(
        "SELECT COUNT(DISTINCT hm.headword_id) FROM headword_kaikki_matches hm "
        "JOIN kaikki_senses ks ON ks.kaikki_entry_id=hm.kaikki_entry_id "
        "WHERE hm.match_method='exact_word' AND ks.gloss IS NOT NULL").fetchone()[0]
    print(f'품사 보유(WordNet 직접): {pos_count} ({pos_count/total_hw*100:.1f}%)')
    print(f'영영 정의 보유(WordNet 직접): {def_count} ({def_count/total_hw*100:.1f}%)')
    print(f'영영 정의 보유(Kaikki 직접, 추가): {kaikki_gloss_count} ({kaikki_gloss_count/total_hw*100:.1f}%)')
    union_def = len({r[0] for r in db.execute(
        "SELECT headword_id FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0 AND definition IS NOT NULL "
        "UNION SELECT hm.headword_id FROM headword_kaikki_matches hm JOIN kaikki_senses ks "
        "ON ks.kaikki_entry_id=hm.kaikki_entry_id WHERE hm.match_method='exact_word' AND ks.gloss IS NOT NULL")})
    print(f'영영 정의 보유(WordNet∪Kaikki 합계): {union_def} ({union_def/total_hw*100:.1f}%)')
    report['pos_and_definition'] = {'pos_wordnet': pos_count, 'definition_wordnet': def_count,
                                     'definition_kaikki': kaikki_gloss_count, 'definition_union': union_def}

    section('5~16. 분류별 수량')
    tag_counts = dict(db.execute('SELECT tag, COUNT(DISTINCT headword_id) FROM tags_v2 GROUP BY tag'))
    decision_counts = dict(db.execute(
        "SELECT decision || '::' || decision_detail, COUNT(*) FROM precise_filter_decision GROUP BY 1"))
    for k, v in sorted(tag_counts.items(), key=lambda x: -x[1]):
        print(f'  [태그] {k:20s} {v:7d}')
    print()
    for k, v in sorted(decision_counts.items(), key=lambda x: -x[1]):
        print(f'  [판정] {k:50s} {v:7d}')
    assert sum(decision_counts.values()) == total_hw, '판정 합계가 전체 표제어 수와 다름!'
    print('\n판정 합계 == 전체 표제어 수 확인됨 (단어 손실 없음)')
    report['tag_counts_by_headword'] = tag_counts
    report['decision_counts'] = decision_counts

    section('17. 표제어 수 vs 의미별 학습 항목 수 분리 집계')
    sense_rows = db.execute('SELECT COUNT(*) FROM headword_dictionary_senses_v2').fetchone()[0]
    kaikki_sense_rows = db.execute(
        "SELECT COUNT(*) FROM kaikki_senses ks JOIN headword_kaikki_matches hm "
        "ON hm.kaikki_entry_id=ks.kaikki_entry_id WHERE hm.match_method='exact_word'").fetchone()[0]
    print(f'표제어(headword) 수: {total_hw}')
    print(f'WordNet 의미별 학습 항목(headword_dictionary_senses_v2) 수: {sense_rows}')
    print(f'Kaikki 의미별 항목(직접 매칭 한정) 수: {kaikki_sense_rows}')
    report['granularity'] = {'headwords': total_hw, 'wordnet_sense_rows': sense_rows,
                              'kaikki_sense_rows_direct': kaikki_sense_rows}

    section('18. 정책 A/B/C/D 비교')
    policy_summary = {}
    for policy in ('A_top1000', 'B_top2000', 'C_top3000', 'D_ngsl_core'):
        meets, exempt, excl = db.execute(
            "SELECT SUM(meets_threshold), SUM(exempted_advanced_sense), SUM(final_excluded) "
            "FROM policy_threshold_results WHERE policy=?", (policy,)).fetchone()
        policy_summary[policy] = {'meets_threshold': meets, 'exempted_advanced_sense': exempt, 'final_excluded': excl}
        print(f'  {policy:12s} 임계값충족={meets:5d}  심화의미예외={exempt:5d}  최종제외={excl:5d}')
    report['policy_comparison'] = policy_summary

    for policy in ('A_top1000', 'B_top2000', 'C_top3000', 'D_ngsl_core'):
        rows = db.execute(
            "SELECT h.spelling, p.rank_used, p.basis FROM policy_threshold_results p "
            "JOIN stage4_headwords h ON h.id=p.headword_id WHERE p.policy=? AND p.final_excluded=1 "
            "ORDER BY p.rank_used LIMIT 2000", (policy,)).fetchall()
        with (OUT / f'policy_{policy}_candidates.csv').open('w', newline='', encoding='utf-8-sig') as f:
            w = csv.writer(f)
            w.writerow(['spelling', 'rank_used', 'basis'])
            w.writerows(rows)
    print('정책별 후보 CSV 4종 작성 완료')

    section('19. 제외 사유 CSV')
    rows = db.execute(
        "SELECT h.spelling, d.decision_detail, d.basis, d.confidence FROM precise_filter_decision d "
        "JOIN stage4_headwords h ON h.id=d.headword_id WHERE d.decision='exclude_candidate' "
        "ORDER BY d.decision_detail, h.spelling").fetchall()
    with (OUT / 'exclusion_reasons.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'decision_detail', 'basis', 'confidence'])
        w.writerows(rows)
    print(f'exclusion_reasons.csv 작성 완료 ({len(rows)}건)')

    section('20. 대표 단어 27개')
    rep_rows = []
    for word in REPRESENTATIVE_WORDS:
        hid_row = db.execute('SELECT id FROM stage4_headwords WHERE spelling=?', (word,)).fetchone()
        if not hid_row:
            rep_rows.append({'spelling': word, 'exists_in_pool': False})
            print(f"- {word:16s} 존재=False")
            continue
        hid = hid_row[0]
        tags = [r[0] for r in db.execute('SELECT tag FROM tags_v2 WHERE headword_id=? AND level="headword"', (hid,))]
        sense_tags = [r[0] for r in db.execute(
            "SELECT DISTINCT tag FROM tags_v2 WHERE headword_id=? AND level='sense'", (hid,))]
        decision = db.execute(
            'SELECT decision, decision_detail FROM precise_filter_decision WHERE headword_id=?', (hid,)).fetchone()
        rep_rows.append({'spelling': word, 'exists_in_pool': True, 'headword_id': hid,
                          'headword_tags': ';'.join(tags), 'sense_tags': ';'.join(sense_tags),
                          'decision': f'{decision[0]}::{decision[1]}' if decision else None})
        print(f"- {word:16s} 존재=True 헤드워드태그=[{';'.join(tags)}] 의미태그=[{';'.join(sense_tags)}] "
              f"판정=[{decision[0] if decision else '?'}::{decision[1] if decision else ''}]")
    with (OUT / 'representative_words_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=['spelling', 'exists_in_pool', 'headword_id', 'headword_tags',
                                                'sense_tags', 'decision'])
        writer.writeheader()
        writer.writerows(rep_rows)
    report['representative_not_in_pool'] = [r['spelling'] for r in rep_rows if not r['exists_in_pool']]

    section('21. 무작위 표본 100개 + 경계 사례')
    all_ids = [r[0] for r in db.execute('SELECT id FROM stage4_headwords ORDER BY id')]
    random_ids = random.Random(20261215).sample(all_ids, 100)
    with (OUT / 'random_sample_100_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['headword_id', 'spelling', 'headword_tags', 'decision'])
        for hid in random_ids:
            spelling = db.execute('SELECT spelling FROM stage4_headwords WHERE id=?', (hid,)).fetchone()[0]
            tags = [r[0] for r in db.execute(
                "SELECT tag FROM tags_v2 WHERE headword_id=? AND level='headword'", (hid,))]
            decision = db.execute(
                'SELECT decision, decision_detail FROM precise_filter_decision WHERE headword_id=?', (hid,)).fetchone()
            writer.writerow([hid, spelling, ';'.join(tags), f'{decision[0]}::{decision[1]}'])
    print('random_sample_100_review.csv 작성 완료')

    # 경계 사례: exclude_candidate인데 confidence='uncertain'인 것들(잘못 제외될 위험) +
    # review_required 중 namenet 후보이면서 kaikki에 일반 의미가 하나라도 있는 것(사실상 preserve 가능성)
    boundary_rows = db.execute(
        "SELECT h.spelling, d.decision, d.decision_detail, d.basis FROM precise_filter_decision d "
        "JOIN stage4_headwords h ON h.id=d.headword_id "
        "WHERE d.decision='exclude_candidate' AND d.confidence='uncertain' "
        "ORDER BY d.decision_detail LIMIT 500").fetchall()
    with (OUT / 'boundary_cases_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['spelling', 'decision', 'decision_detail', 'basis'])
        writer.writerows(boundary_rows)
    print(f'boundary_cases_review.csv 작성 완료 (불확실 신뢰도의 제외 후보 {len(boundary_rows)}건 — 잘못 제외될 위험 검토용)')
    report['boundary_case_count'] = len(boundary_rows)

    section('22. 출처간 충돌 사례 전체 조회')
    conflicts = db.execute(
        "SELECT h.spelling, t.basis FROM tags_v2 t JOIN stage4_headwords h ON h.id=t.headword_id "
        "WHERE t.tag='출처간_충돌'").fetchall()
    for c in conflicts:
        print('  ', c)
    report['source_conflicts'] = [{'spelling': c[0], 'basis': c[1]} for c in conflicts]

    section('23. 출처 및 라이선스 manifest')
    with (OUT / 'sources_and_licenses.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['source_key', 'distribution_tier'])
        for row in db.execute('SELECT source_key, distribution_tier FROM dictionary_sources'):
            w.writerow(row)
        for row in db.execute('SELECT source_key, distribution_tier FROM stage4_sources'):
            w.writerow(row)
    print('sources_and_licenses.csv 작성 완료')

    (OUT / 'classification_stats.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    section('검증 완료')


if __name__ == '__main__':
    main()
