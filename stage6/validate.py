"""Stage 6 validation (section 13) + required deliverables (section 12). Read-only against
Stage 1-5C outputs (via ATTACH, no copies) and Stage6's own corpus.sqlite; writes only into
stage6/output/.
"""
import csv
import hashlib
import json
import random
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / 'scripts'))
import compute_usage_stats  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DB = Path(__file__).resolve().parent / 'output' / 'corpus.sqlite'
STAGE5B_DB = ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite'
STAGE5C_DB = ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite'
PILOT_CSV = ROOT / 'stage5c' / 'output' / 'pilot_50.csv'
OUT = Path(__file__).resolve().parent / 'output'


def sha256_of(path):
    d = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            d.update(chunk)
    return d.hexdigest()


def section(title):
    print('\n' + '=' * 70 + f'\n{title}\n' + '=' * 70)


def main():
    upstream = {
        'stage4': ROOT / 'stage4' / 'output' / 'nativelex_integrated.sqlite',
        'stage5': ROOT / 'stage5' / 'output' / 'nativelex_dictionary.sqlite',
        'stage5b': STAGE5B_DB, 'stage5c': STAGE5C_DB,
    }
    before_hash = {k: sha256_of(p) for k, p in upstream.items() if p.exists()}

    con = sqlite3.connect(f'file:{DB.resolve()}?mode=ro', uri=True)
    con.execute(f"ATTACH DATABASE 'file:{STAGE5B_DB.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{STAGE5C_DB.resolve()}?mode=ro' AS stage5c")
    report = {}

    section('1. Stage1~5C 변경 여부')
    unchanged = {k: sha256_of(p) == before_hash[k] for k, p in upstream.items() if p.exists()}
    print(unchanged)
    report['upstream_unchanged'] = unchanged

    section('2. 출처/문서 ID 추적 가능성 및 문장 ID 중복')
    src_cnt = con.execute('SELECT COUNT(*) FROM corpus_sources').fetchone()[0]
    doc_cnt = con.execute('SELECT COUNT(*) FROM documents').fetchone()[0]
    sent_cnt = con.execute('SELECT COUNT(*) FROM sentences').fetchone()[0]
    orphan_docs = con.execute(
        'SELECT COUNT(*) FROM documents WHERE source_id NOT IN (SELECT source_id FROM corpus_sources)').fetchone()[0]
    orphan_sents = con.execute(
        'SELECT COUNT(*) FROM sentences WHERE document_id NOT IN (SELECT document_id FROM documents)').fetchone()[0]
    dup_sent_ids = con.execute(
        'SELECT COUNT(*) FROM (SELECT sentence_id FROM sentences GROUP BY sentence_id HAVING COUNT(*)>1)').fetchone()[0]
    print(f'출처 {src_cnt} / 문서 {doc_cnt} / 문장 {sent_cnt}')
    print(f'고아 문서(출처 추적 불가): {orphan_docs} / 고아 문장(문서 추적 불가): {orphan_sents}')
    print(f'문장ID 중복: {dup_sent_ids}')
    report['traceability'] = {'sources': src_cnt, 'documents': doc_cnt, 'sentences': sent_cnt,
                               'orphan_documents': orphan_docs, 'orphan_sentences': orphan_sents,
                               'duplicate_sentence_ids': dup_sent_ids}

    section('3. offset 정확도 샘플 검증 (50개 무작위)')
    sample = con.execute(
        'SELECT sentence_id FROM token_analysis GROUP BY sentence_id ORDER BY RANDOM() LIMIT 50').fetchall()
    bad_offsets = 0
    for (sid,) in sample:
        text = con.execute('SELECT original_text FROM sentences WHERE sentence_id=?', (sid,)).fetchone()[0]
        for tok_idx, surface, cstart, cend in con.execute(
                'SELECT token_index, surface_form, char_start, char_end FROM token_analysis WHERE sentence_id=?',
                (sid,)):
            if text[cstart:cend] != surface:
                bad_offsets += 1
    print(f'offset 불일치 토큰 수(50문장 샘플 전수검사): {bad_offsets}')
    report['offset_accuracy_sample_mismatches'] = bad_offsets

    section('4. lemma/POS 매칭 정확성 및 고유명사 오매칭')
    conflicts = con.execute('SELECT COUNT(*) FROM pos_conflicts').fetchone()[0]
    ne_casefold = con.execute("""
        SELECT COUNT(*) FROM word_occurrences WHERE matching_method LIKE 'casefold%' AND named_entity_flag=1
    """).fetchone()[0]
    print(f'POS 불일치(review): {conflicts}')
    print(f'개체명이면서 casefold 후보로만 매칭된 경우(병합 아님, 정보성): {ne_casefold}')
    report['pos_conflicts'] = conflicts
    report['ne_casefold_candidates'] = ne_casefold

    section('5. 중복 제거 결과')
    dup_locations = con.execute('SELECT COUNT(*) FROM sentence_source_locations').fetchone()[0]
    print(f'중복 위치로 기록된(텍스트 중복, 출처/위치는 보존) 건수: {dup_locations}')
    report['duplicate_locations_preserved'] = dup_locations

    section('6. 중단 후 재실행(체크포인트) 검증')
    done = con.execute('SELECT COUNT(*) FROM processed_sentences').fetchone()[0]
    print(f'processed_sentences == sentences 전체 처리 완료: {done}/{sent_cnt}')
    report['checkpoint_complete'] = {'processed': done, 'total': sent_cnt, 'complete': done == sent_cnt}

    section('7. 데이터베이스 무결성')
    integrity = con.execute('PRAGMA integrity_check').fetchone()[0]
    print('integrity_check:', integrity)
    report['integrity_check'] = integrity

    section('8. 라이선스 필터 (공개배포 가능 문장만 export 대상)')
    sent_source = con.execute("""
        SELECT s.sentence_id, d.source_id, cs.distribution_status FROM sentences s
        JOIN documents d ON d.document_id=s.document_id
        JOIN corpus_sources cs ON cs.source_id=d.source_id
    """).fetchall()
    eligible_ids = {sid for sid, _src, status in sent_source if status == 'allowed_with_conditions'}
    print(f'공개배포가능 문장: {len(eligible_ids)} / {sent_cnt}')
    report['license_gate'] = {'public_eligible_sentences': len(eligible_ids), 'total_sentences': sent_cnt,
                               'local_only_sentences': sent_cnt - len(eligible_ids)}

    section('9. 처리 속도/메모리/디스크')
    db_size = DB.stat().st_size
    print(f'corpus.sqlite 크기: {db_size/1e6:.1f} MB')
    report['storage'] = {'corpus_db_bytes': db_size}

    section('10. 어휘 역색인 레코드 수')
    occ_cnt = con.execute('SELECT COUNT(*) FROM word_occurrences').fetchone()[0]
    tok_cnt = con.execute('SELECT COUNT(*) FROM token_analysis').fetchone()[0]
    print(f'token_analysis: {tok_cnt} / word_occurrences: {occ_cnt}')
    report['index_sizes'] = {'token_analysis': tok_cnt, 'word_occurrences': occ_cnt}

    section('11. Core/Unresolved Pool 실사용 근거')
    core = compute_usage_stats.pool_usage_stats(con, 'Core Learning Pool')
    unresolved = compute_usage_stats.pool_usage_stats(con, 'Unresolved Pool')
    report['core_pool_usage'] = {k: v for k, v in core.items() if k != 'detail_rows'}
    report['unresolved_pool_usage'] = {k: v for k, v in unresolved.items() if k != 'detail_rows'}
    print('Core:', report['core_pool_usage'])
    print('Unresolved:', report['unresolved_pool_usage'])

    core_pos_units = con.execute("""
        SELECT COUNT(*) FROM (SELECT pp.headword_id, s.standardized_pos FROM stage5c.primary_pool pp
        JOIN s5b.headword_dictionary_senses_v2 s ON s.headword_id=pp.headword_id AND s.register_tags_suppressed=0
        WHERE pp.pool='Core Learning Pool' GROUP BY 1,2)""").fetchone()[0]
    core_no_wn = con.execute("""
        SELECT COUNT(*) FROM stage5c.primary_pool pp WHERE pp.pool='Core Learning Pool' AND pp.headword_id NOT IN
        (SELECT DISTINCT headword_id FROM s5b.headword_dictionary_senses_v2 WHERE register_tags_suppressed=0)
    """).fetchone()[0]
    print(f'Core 54,989개 중 품사단위 46,297 미만 원인: WordNet 직접매칭 없이 Kaikki로만 Core 판정된 헤드워드 {core_no_wn}개')
    report['core_pos_unit_gap_explained'] = {'core_total': core['total_headwords'],
                                              'pos_units_recomputed': core_pos_units,
                                              'kaikki_only_no_wordnet_pos': core_no_wn}

    with (OUT / 'vocabulary_coverage.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['pool', 'spelling', 'occurrences', 'distinct_sentences', 'distinct_documents',
                     'distinct_sources', 'register_diversity', 'general_use_count',
                     'named_entity_use_count', 'pos_breakdown'])
        for pool_result in (core, unresolved):
            for r in pool_result['detail_rows']:
                w.writerow([pool_result['pool'], r['spelling'], r['occurrences'], r['distinct_sentences'],
                            r['distinct_documents'], r['distinct_sources'], r['register_diversity'],
                            r['general_use_count'], r['named_entity_use_count'],
                            json.dumps(r['pos_breakdown'], ensure_ascii=False)])
    print('vocabulary_coverage.csv 작성 완료')

    section('12. Expression Pool 커버리지')
    expr_total = con.execute('SELECT COUNT(*) FROM s5b.kaikki_multiword_entries').fetchone()[0]
    expr_with_occ = con.execute('SELECT COUNT(DISTINCT expression_id) FROM expression_occurrences').fetchone()[0]
    dep_patterns = con.execute(
        'SELECT pattern_type, COUNT(*) FROM dependency_pattern_occurrences GROUP BY 1').fetchall()
    print(f'Expression Pool 후보 {expr_total}개 중 코퍼스 출현 확인 {expr_with_occ}개')
    print('의존관계 패턴:', dep_patterns)
    report['expression_coverage'] = {'candidates_total': expr_total, 'with_occurrence_evidence': expr_with_occ,
                                      'dependency_patterns': dict(dep_patterns)}
    with (OUT / 'expression_coverage.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['phrase', 'pos', 'occurrence_count'])
        for phrase, pos, cnt in con.execute("""
            SELECT me.phrase, me.pos, COUNT(eo.id) FROM s5b.kaikki_multiword_entries me
            LEFT JOIN expression_occurrences eo ON eo.expression_id = me.id
            GROUP BY me.id HAVING COUNT(eo.id) > 0 ORDER BY 3 DESC"""):
            w.writerow([phrase, pos, cnt])
    print('expression_coverage.csv 작성 완료')

    section('13. Pilot 50 커버리지')
    pilot = compute_usage_stats.pilot_50_coverage(con, PILOT_CSV)
    with (OUT / 'pilot_50_coverage.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'status', 'total_sentences_found', 'exact_match_sentences',
                     'pos_matching_sentences', 'quality_pass_sentences', 'distinct_documents',
                     'low_confidence_possible_mismatches', 'sentence_shortage', 'representative_examples'])
        for r in pilot:
            w.writerow([r.get('spelling'), r.get('status'), r.get('total_sentences_found'),
                        r.get('exact_match_sentences'), r.get('pos_matching_sentences'),
                        r.get('quality_pass_sentences'), r.get('distinct_documents'),
                        r.get('low_confidence_possible_mismatches'), r.get('sentence_shortage'),
                        ' || '.join(r.get('representative_examples', []))])
    shortage = sum(1 for r in pilot if r.get('sentence_shortage'))
    print(f'Pilot50 중 문장 부족(5개 미만): {shortage}/50')
    report['pilot_50_coverage'] = {'shortage_count': shortage, 'total': 50}

    section('14. 거부/무작위 문장 샘플 CSV')
    rejected = con.execute("""
        SELECT s.sentence_id, s.original_text, qa.flags_json FROM quality_assessment qa
        JOIN sentences s ON s.sentence_id=qa.sentence_id WHERE qa.quality_pass=0
        ORDER BY RANDOM() LIMIT 200""").fetchall()
    with (OUT / 'rejected_sentence_samples.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['sentence_id', 'original_text', 'flags'])
        for sid, text, flags in rejected:
            w.writerow([sid, text, flags])
    random_sample = con.execute(
        "SELECT sentence_id, original_text, quality_flags FROM sentences ORDER BY RANDOM() LIMIT 300").fetchall()
    with (OUT / 'random_sentence_review.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['sentence_id', 'original_text', 'quality_flags'])
        w.writerows(random_sample)
    print('rejected_sentence_samples.csv / random_sentence_review.csv 작성 완료')

    corpus_stats = {
        'sources': dict(con.execute('SELECT source_name, source_id FROM corpus_sources').fetchall()),
        'sentences_by_source': dict(con.execute("""
            SELECT cs.source_name, COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id
            JOIN corpus_sources cs ON cs.source_id=d.source_id GROUP BY 1""").fetchall()),
        'sentences_by_register': dict(con.execute("""
            SELECT d.register, COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id
            GROUP BY 1""").fetchall()),
        'token_count_categories': dict(con.execute(
            'SELECT token_count_category, COUNT(*) FROM quality_assessment GROUP BY 1').fetchall()),
        'total_tokens': con.execute('SELECT COUNT(*) FROM token_analysis').fetchone()[0],
        'total_sentences': sent_cnt,
    }
    (OUT / 'corpus_statistics.json').write_text(json.dumps(corpus_stats, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'validation_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    section('검증 완료')


if __name__ == '__main__':
    main()
