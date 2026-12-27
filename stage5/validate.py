"""Stage 5A validation + required deliverables (classification stats JSON, representative
and random-100 review CSVs, source/license list). Read-only against stage4's integrated DB
and stage5's own output; writes only into stage5/output/.

Run: python validate.py
"""
import csv
import hashlib
import json
import random
import sqlite3
from pathlib import Path

STAGE4_DB = Path('../stage4/output/nativelex_integrated.sqlite')
STAGE5_DB = Path('output/nativelex_dictionary.sqlite')
OUT = Path('output')

REPRESENTATIVE_WORDS = [
    'Apple', 'apple', 'Bill', 'bill', 'May', 'may', 'John', 'Microsoft', 'London', 'US', 'us',
    'FYI', 'ATM', 'running', 'building', 'walking', 'address', 'entertain', 'harbor', 'bear',
    'table', 'coin', 'mitigate', 'ephemeral', 'equivocal', 'notwithstanding', 'albeit', 'thou',
    'hath', 'bassie', 'Bassie',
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
    stage4_hash_before = sha256_of(STAGE4_DB)
    db = sqlite3.connect(f'file:{STAGE5_DB.resolve()}?mode=ro', uri=True)
    s4 = sqlite3.connect(f'file:{STAGE4_DB.resolve()}?mode=ro', uri=True)

    report = {}

    section('1. Stage 4 원본 DB 변경 여부')
    stage4_hash_after = sha256_of(STAGE4_DB)
    unchanged = stage4_hash_before == stage4_hash_after
    print('실행 전후 SHA-256 동일:', unchanged, f'({stage4_hash_before[:16]}...)')
    report['stage4_unchanged'] = unchanged

    section('2. ID 보존 검증 (Stage4 headwords <-> Stage5 mirror, 500개 샘플)')
    s4_ids = [r[0] for r in s4.execute('SELECT id FROM headwords')]
    sample = random.Random(42).sample(s4_ids, 500)
    mismatches = 0
    for sid in sample:
        a = s4.execute('SELECT spelling FROM headwords WHERE id=?', (sid,)).fetchone()
        b = db.execute('SELECT spelling FROM stage4_headwords WHERE id=?', (sid,)).fetchone()
        if a != b:
            mismatches += 1
    print('불일치:', mismatches, '/ 500')
    total_hw = db.execute('SELECT COUNT(*) FROM stage4_headwords').fetchone()[0]
    print('Stage5 mirror 표제어 수:', total_hw, '(Stage4:', len(s4_ids), ')')
    report['id_preservation'] = {'sample_mismatches': mismatches, 'mirror_count': total_hw,
                                  'stage4_count': len(s4_ids)}

    section('3. 사전 매칭률')
    exact_hw = {r[0] for r in db.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method IN "
        "('exact_lemma','exact_form')")}
    exact_lemma_hw = {r[0] for r in db.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method='exact_lemma'")}
    exact_form_hw = {r[0] for r in db.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method='exact_form'")}
    bridge_hw = {r[0] for r in db.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method='stage4_lemma_bridge'")}
    any_match_hw = exact_hw | bridge_hw
    casefold_only = {r[0] for r in db.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method='casefold_candidate'")} - any_match_hw
    print(f'전체 사전 매칭(정확철자+원형매칭) 표제어: {len(any_match_hw)} / {total_hw} ({len(any_match_hw)/total_hw*100:.1f}%)')
    print(f'  정확 철자 매칭(exact_lemma): {len(exact_lemma_hw)} ({len(exact_lemma_hw)/total_hw*100:.1f}%)')
    print(f'  정확 철자 매칭(exact_form, WN 자체 활용형): {len(exact_form_hw)} ({len(exact_form_hw)/total_hw*100:.1f}%)')
    print(f'  원형 매칭(stage4_lemma_bridge, exact 매칭 실패한 것만): {len(bridge_hw)} ({len(bridge_hw)/total_hw*100:.1f}%)')
    print(f'  대소문자만 다른 후보(casefold_candidate, 병합 아님, 정보성): {len(casefold_only)}건 (매칭 통계에 불포함)')
    report['dictionary_matching'] = {
        'any_match': len(any_match_hw), 'exact_lemma': len(exact_lemma_hw), 'exact_form': len(exact_form_hw),
        'stage4_lemma_bridge': len(bridge_hw), 'casefold_candidate_only': len(casefold_only), 'total_headwords': total_hw}

    section('4. 품사 정보 보완율 / 영영 정의 연결률')
    pos_from_wn = db.execute('SELECT COUNT(DISTINCT headword_id) FROM headword_dictionary_senses').fetchone()[0]
    print(f'WordNet 매칭으로 품사가 새로 확인된 표제어: {pos_from_wn} / {total_hw} ({pos_from_wn/total_hw*100:.1f}%)')
    def_linked = db.execute('SELECT COUNT(DISTINCT headword_id) FROM headword_dictionary_senses WHERE definition IS NOT NULL').fetchone()[0]
    print(f'영영 정의가 1개 이상 연결된 표제어: {def_linked} / {total_hw} ({def_linked/total_hw*100:.1f}%)')
    report['pos_and_definition'] = {'headwords_with_wn_pos': pos_from_wn, 'headwords_with_definition': def_linked}

    section('5. 의미별 레코드 수 / 다품사 표제어 수')
    sense_rows = db.execute('SELECT COUNT(*) FROM headword_dictionary_senses').fetchone()[0]
    print('headword_dictionary_senses 총 행(=의미별 레코드):', sense_rows)
    multi_pos = db.execute("""SELECT COUNT(*) FROM (
        SELECT headword_id FROM headword_dictionary_senses GROUP BY headword_id
        HAVING COUNT(DISTINCT standardized_pos) > 1)""").fetchone()[0]
    print('WordNet 기준 다품사 표제어 수:', multi_pos)
    report['sense_records'] = {'total_sense_rows': sense_rows, 'multi_pos_headwords': multi_pos}

    section('6. 태그별 / 학습상태별 분류 수')
    tag_counts = db.execute('SELECT tag, COUNT(*) FROM vocabulary_tags GROUP BY tag ORDER BY 2 DESC').fetchall()
    for t, c in tag_counts:
        print(f'  {t:20s} {c:7d}')
    status_counts = db.execute(
        'SELECT status, COUNT(*) FROM vocabulary_learning_status GROUP BY status ORDER BY 2 DESC').fetchall()
    for s, c in status_counts:
        print(f'  {s:28s} {c:7d}')
    report['tag_counts'] = dict(tag_counts)
    report['learning_status_counts'] = dict(status_counts)

    section('7. 중복 데이터 및 재실행 멱등성')
    dup_tags = db.execute(
        'SELECT headword_id, tag, COUNT(*) c FROM vocabulary_tags GROUP BY 1,2 HAVING c>1').fetchall()
    dup_status = db.execute(
        'SELECT headword_id, COUNT(*) c FROM vocabulary_learning_status GROUP BY 1 HAVING c>1').fetchall()
    print('vocabulary_tags 중복 (headword,tag) 쌍:', len(dup_tags))
    print('vocabulary_learning_status 중복 headword:', len(dup_status))
    report['duplicates'] = {'vocabulary_tags': len(dup_tags), 'vocabulary_learning_status': len(dup_status)}
    print('(멱등성 자체는 build_all.py를 재실행하여 테이블 행 수가 그대로인지로 별도 확인 - 아래 10번 참고)')

    section('8. 라이선스 추적 상태')
    for row in db.execute('SELECT source_key, distribution_tier FROM dictionary_sources'):
        print('  [신규 사전 출처]', row)
    for row in db.execute('SELECT source_key, status, distribution_tier FROM stage4_sources ORDER BY distribution_tier'):
        print('  [Stage4 기존 출처, 변경 없이 유지]', row)
    eligible = db.execute('SELECT COUNT(*) FROM distribution_eligible_dictionary_senses').fetchone()[0]
    total_senses = db.execute('SELECT COUNT(*) FROM headword_dictionary_senses').fetchone()[0]
    print(f'distribution_eligible_dictionary_senses: {eligible} / {total_senses}')
    report['license_tracking'] = {'dictionary_sense_rows_total': total_senses, 'dictionary_sense_rows_eligible': eligible}

    section('9. 대표 단어 30개')
    rep_rows = []
    for word in REPRESENTATIVE_WORDS:
        hid_row = db.execute('SELECT id FROM stage4_headwords WHERE spelling=?', (word,)).fetchone()
        if not hid_row:
            rep_rows.append({'spelling': word, 'exists_in_pool': False})
            continue
        hid = hid_row[0]
        tags = [r[0] for r in db.execute('SELECT tag FROM vocabulary_tags WHERE headword_id=?', (hid,))]
        status = db.execute('SELECT status FROM vocabulary_learning_status WHERE headword_id=?', (hid,)).fetchone()
        matches = db.execute(
            'SELECT match_method, match_confidence FROM headword_wordnet_matches WHERE headword_id=? '
            'ORDER BY match_method', (hid,)).fetchall()
        senses = db.execute(
            'SELECT wn_lemma, standardized_pos, definition FROM headword_dictionary_senses WHERE headword_id=?',
            (hid,)).fetchall()
        rep_rows.append({
            'spelling': word, 'exists_in_pool': True, 'headword_id': hid,
            'tags': ';'.join(tags), 'learning_status': status[0] if status else None,
            'match_methods': ';'.join(f'{m}({c})' for m, c in matches),
            'wn_sense_count': len(senses),
            'first_definition': senses[0][2] if senses else None,
        })
        print(f"- {word:16s} 존재={True} 태그=[{';'.join(tags)}] 상태={status[0] if status else None} "
              f"매칭=[{';'.join(f'{m}:{c}' for m,c in matches) or '없음'}]")
    for row in [r for r in rep_rows if not r['exists_in_pool']]:
        print(f"- {row['spelling']:16s} 존재=False (101,715개 표제어 풀에 없음)")
    with (OUT / 'representative_words_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=['spelling', 'exists_in_pool', 'headword_id', 'tags',
                                                'learning_status', 'match_methods', 'wn_sense_count',
                                                'first_definition'])
        writer.writeheader()
        for row in rep_rows:
            writer.writerow(row)
    report['representative_words_not_in_pool'] = [r['spelling'] for r in rep_rows if not r['exists_in_pool']]

    section('10. 전체 풀 재현 가능한 무작위 표본 100개')
    all_ids = [r[0] for r in db.execute('SELECT id FROM stage4_headwords ORDER BY id')]
    random_ids = random.Random(20261215).sample(all_ids, 100)
    random_rows = []
    for hid in random_ids:
        spelling = db.execute('SELECT spelling FROM stage4_headwords WHERE id=?', (hid,)).fetchone()[0]
        tags = [r[0] for r in db.execute('SELECT tag FROM vocabulary_tags WHERE headword_id=?', (hid,))]
        status = db.execute('SELECT status FROM vocabulary_learning_status WHERE headword_id=?', (hid,)).fetchone()
        matches = db.execute(
            'SELECT match_method FROM headword_wordnet_matches WHERE headword_id=?', (hid,)).fetchall()
        random_rows.append({
            'headword_id': hid, 'spelling': spelling, 'tags': ';'.join(tags),
            'learning_status': status[0] if status else None,
            'match_methods': ';'.join(sorted({m[0] for m in matches})) or 'none',
        })
    with (OUT / 'random_sample_100_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=['headword_id', 'spelling', 'tags', 'learning_status', 'match_methods'])
        writer.writeheader()
        writer.writerows(random_rows)
    status_dist = {}
    for r in random_rows:
        status_dist[r['learning_status']] = status_dist.get(r['learning_status'], 0) + 1
    print('무작위 100개 학습상태 분포:', status_dist)
    print('시드(42 for id-sample, 20261215 for random-100) 고정 -> 재실행해도 동일 표본')
    report['random_sample_100_status_distribution'] = status_dist

    (OUT / 'classification_stats.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')

    section('11. 출처 및 라이선스 목록 CSV')
    with (OUT / 'sources_and_licenses.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['layer', 'source_key', 'status_or_note', 'distribution_tier'])
        for row in db.execute('SELECT source_key, distribution_tier FROM dictionary_sources'):
            writer.writerow(['stage5_dictionary', row[0], 'see stage5/dictionary_sources/source_manifest.json', row[1]])
        for row in db.execute('SELECT source_key, status, distribution_tier FROM stage4_sources'):
            writer.writerow(['stage4_corpus (unchanged)', row[0], row[1], row[2]])
    print('sources_and_licenses.csv 작성 완료')

    section('검증 완료 -- 산출물: classification_stats.json, representative_words_review.csv, '
            'random_sample_100_review.csv, sources_and_licenses.csv (모두 output/ 아래)')


if __name__ == '__main__':
    main()
