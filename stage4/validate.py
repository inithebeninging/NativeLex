"""Stage 4 validation: integrity, ID preservation vs Stage 2, frequency extraction coverage,
missing-data proportions, per-source counts, and a 30-headword representative sample.
Read-only against stage4/output and nativelex_stage2/output; writes nothing upstream.
Run: python validate.py --db output/nativelex_integrated.sqlite \
    --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite
"""
import argparse
import json
import random
import sqlite3
from pathlib import Path


def section(title):
    print('\n' + '=' * 70)
    print(title)
    print('=' * 70)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/nativelex_integrated.sqlite'))
    parser.add_argument('--stage2', type=Path, default=Path('../nativelex_stage2/output/nativelex_staging.sqlite'))
    args = parser.parse_args()

    db = sqlite3.connect(f'file:{args.db.resolve()}?mode=ro', uri=True)
    s2 = sqlite3.connect(f'file:{args.stage2.resolve()}?mode=ro', uri=True)

    section('1. SQLite 무결성')
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    fk = db.execute('PRAGMA foreign_key_check').fetchall()
    assert not fk, fk
    print('integrity_check: ok')
    print('foreign_key_check 위반:', len(fk), '건')

    section('2. 테이블별 행 수')
    tables = ['headwords', 'lexical_units', 'observations', 'provenance', 'form_links',
              'definition_candidates', 'document_pages', 'frequency_summary',
              'inflection_candidates', 'expressions', 'expression_senses', 'dialogue_turns',
              'expression_headword_links', 'sources', 'dataset_source_map',
              'vocabulary_classification']
    expected_from_stage2 = {
        'headwords': 101715, 'lexical_units': 133430, 'observations': 179875,
        'provenance': 179875, 'form_links': 29048, 'definition_candidates': 3530,
        'document_pages': 351,
    }
    for t in tables:
        n = db.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0]
        flag = ''
        if t in expected_from_stage2:
            flag = '  OK' if n == expected_from_stage2[t] else f'  !! Stage2={expected_from_stage2[t]}'
        print(f'  {t:28s} {n:8d}{flag}')

    section('3. 원본 ID 보존 검증 (Stage 2 <-> Stage 4, 샘플 500개 무작위)')
    s2_ids = [r[0] for r in s2.execute('SELECT id FROM spelling_groups')]
    sample_ids = random.sample(s2_ids, 500)
    mismatches = 0
    for sid in sample_ids:
        s2_row = s2.execute('SELECT spelling, casefold_key FROM spelling_groups WHERE id=?', (sid,)).fetchone()
        s4_row = db.execute('SELECT spelling, casefold_key FROM headwords WHERE id=?', (sid,)).fetchone()
        if s2_row != s4_row:
            mismatches += 1
    print(f'표제어 500개 샘플 중 ID/철자/casefold 불일치: {mismatches}건')
    # table-level count parity already shown above; also check no extra/missing ids at all
    s4_id_count = db.execute('SELECT COUNT(*) FROM headwords').fetchone()[0]
    s2_id_set = set(s2_ids)
    s4_id_set = {r[0] for r in db.execute('SELECT id FROM headwords')}
    print('Stage2에만 있고 Stage4에 없는 id:', len(s2_id_set - s4_id_set))
    print('Stage4에만 있고 Stage2에 없는 id:', len(s4_id_set - s2_id_set))

    section('4. 빈도 정보 추출 성공률')
    total_obs = db.execute('SELECT COUNT(*) FROM observations').fetchone()[0]
    freq_rows = db.execute('SELECT COUNT(*) FROM frequency_summary').fetchone()[0]
    print(f'관측(observations) 총 {total_obs}건 중 frequency_summary로 정규화된 행: {freq_rows}건 '
          f'({freq_rows/total_obs*100:.1f}%)')
    print('정규화 대상에서 제외된 데이터셋(서브장르/활용형 연결용, 별도 테이블에 이미 보존됨):')
    for row in db.execute("""
        SELECT dataset, COUNT(*) FROM observations
        WHERE dataset NOT IN (SELECT DISTINCT dataset FROM frequency_summary)
        GROUP BY dataset"""):
        print('  ', row)
    null_rows = db.execute(
        'SELECT COUNT(*) FROM frequency_summary WHERE rank IS NULL AND freq_per_million IS NULL AND raw_count IS NULL'
    ).fetchone()[0]
    print(f'rank/freq/raw_count 모두 NULL인 행(원자료 자체가 #N/A 등으로 결측): {null_rows}건')

    section('5. 표제어 단위 결측 비율 (품사 / 빈도)')
    total_hw = db.execute('SELECT COUNT(*) FROM headwords').fetchone()[0]
    no_pos = db.execute("""
        SELECT COUNT(*) FROM headwords h WHERE NOT EXISTS
        (SELECT 1 FROM lexical_units u WHERE u.headword_id=h.id AND u.pos_raw!='')""").fetchone()[0]
    no_freq = db.execute("""
        SELECT COUNT(*) FROM headwords h WHERE NOT EXISTS
        (SELECT 1 FROM frequency_summary f WHERE f.headword_id=h.id)""").fetchone()[0]
    no_def = db.execute("""
        SELECT COUNT(*) FROM headwords h WHERE NOT EXISTS
        (SELECT 1 FROM definition_candidates d WHERE d.headword_id=h.id)""").fetchone()[0]
    print(f'품사 정보 전혀 없는 표제어: {no_pos} / {total_hw} ({no_pos/total_hw*100:.1f}%)')
    print(f'빈도 정보 전혀 없는 표제어(=0이 아니라 "데이터 없음"): {no_freq} / {total_hw} ({no_freq/total_hw*100:.1f}%)')
    print(f'정의 후보 전혀 없는 표제어: {no_def} / {total_hw} ({no_def/total_hw*100:.1f}%)')
    print('주의: "빈도 정보 없음"은 해당 코퍼스 표본에 단어가 없었다는 뜻이며 빈도 0으로 취급하지 않음.')

    section('6. 출처(코퍼스 edition)별 관측 건수')
    for row in db.execute("""
        SELECT corpus_edition, representation, COUNT(*), COUNT(DISTINCT headword_id)
        FROM frequency_summary GROUP BY corpus_edition, representation ORDER BY 1,2"""):
        print(f'  {row[0]:20s} {row[1]:8s} 관측 {row[2]:7d}  고유표제어 {row[3]:7d}')

    section('7. 출처별 라이선스/배포 등급')
    for row in db.execute('SELECT source_key, status, distribution_tier FROM sources ORDER BY distribution_tier, source_key'):
        print(f'  [{row[2]:26s}] {row[0]:42s} status={row[1]}')
    eligible_obs = db.execute('SELECT COUNT(*) FROM distribution_eligible_observations').fetchone()[0]
    blocked_obs = total_obs - eligible_obs
    print(f'\ndistribution_eligible_observations: {eligible_obs} / {total_obs} 관측 '
          f'(나머지 {blocked_obs}건은 공개배포 전 재검토 전까지 자동 제외)')
    eligible_expr = db.execute('SELECT COUNT(*) FROM distribution_eligible_expressions').fetchone()[0]
    total_expr = db.execute('SELECT COUNT(*) FROM expressions').fetchone()[0]
    print(f'distribution_eligible_expressions: {eligible_expr} / {total_expr}')

    section('8. 필터링 준비 상태 (vocabulary_classification)')
    for row in db.execute(
            'SELECT category, confidence, COUNT(*) FROM vocabulary_classification GROUP BY 1,2 ORDER BY 3 DESC'):
        print(f'  {row[0]:20s} ({row[1]:10s}) {row[2]:7d}')
    print('casefold_siblings (대소문자만 다른 변이형, 고유명사/일반어 중복 후보) 상위 10:')
    for row in db.execute('SELECT * FROM casefold_siblings ORDER BY variant_count DESC LIMIT 10'):
        print('  ', row)

    section('9. 대표 단어 30개 조회')
    sample_words = [
        'the', 'work', 'speed', 'punch', 'reluctant', 'lack', 'running', 'cats', 'May', 'may',
        'I', 'i', 'US', 'us', 'Bill', 'bill', 'Apple', 'apple', 'TRUE', 'go', 'take', 'break',
        'mitigate', 'ephemeral', 'bassie', 'Bassie', 'subtle', 'hesitant', 'unwilling', 'resistant',
    ]
    found, not_found = 0, []
    for word in sample_words:
        row = db.execute('SELECT id FROM headwords WHERE spelling=?', (word,)).fetchone()
        if not row:
            not_found.append(word)
            continue
        found += 1
        hid = row[0]
        pos = [r[0] for r in db.execute(
            "SELECT DISTINCT pos_raw FROM lexical_units WHERE headword_id=? AND pos_raw!=''", (hid,))]
        freq = db.execute(
            'SELECT corpus_edition, representation, rank, freq_per_million FROM frequency_summary '
            'WHERE headword_id=? ORDER BY corpus_edition', (hid,)).fetchall()
        cls = db.execute('SELECT category FROM vocabulary_classification WHERE headword_id=?', (hid,)).fetchone()
        defn = db.execute('SELECT definition FROM definition_candidates WHERE headword_id=? LIMIT 1', (hid,)).fetchone()
        print(f"- '{word}'  pos={pos or '없음'}  분류={cls[0] if cls else '?'}")
        for f in freq:
            print(f"    {f[0]:16s} {f[1]:8s} rank={f[2]}  freq/백만={f[3]}")
        if defn:
            print(f"    정의: {defn[0][:80]}")
    print(f'\n조회됨: {found}/30, 미존재(표제어 풀에 없음): {not_found}')

    section('검증 완료')


if __name__ == '__main__':
    main()
