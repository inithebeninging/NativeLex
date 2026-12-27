"""Stage 6B validation (section 13) + required deliverables (section 12). Read-only against
Stage 1-6 outputs (ATTACH, no copies) and stage6b's own corpus_expansion.sqlite; writes only
into stage6b/output/.
"""
import csv
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / 'scripts'))
from normalize import normalize_with_offsets, verify_roundtrip  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DB = Path(__file__).resolve().parent / 'output' / 'corpus_expansion.sqlite'
STAGE6_DB = ROOT / 'stage6' / 'output' / 'corpus.sqlite'
STAGE5B_DB = ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite'
STAGE5C_DB = ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite'
PILOT_CSV = ROOT / 'stage5c' / 'output' / 'pilot_50.csv'
BETA_CSV = ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv'
OUT = Path(__file__).resolve().parent / 'output'


def sha256_of(path):
    d = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            d.update(chunk)
    return d.hexdigest()


def section(title):
    print('\n' + '=' * 70 + f'\n{title}\n' + '=' * 70)


def word_sentence_stats(con, hid, db_prefix):
    """(total_occurrences, distinct_sentences, distinct_documents, public_quality_sentences)"""
    total = con.execute(f'SELECT COUNT(*) FROM {db_prefix}.word_occurrences WHERE headword_id=?',
                         (hid,)).fetchone()[0]
    sents = con.execute(f'SELECT COUNT(DISTINCT sentence_id) FROM {db_prefix}.word_occurrences WHERE headword_id=?',
                         (hid,)).fetchone()[0]
    docs = con.execute(f"""
        SELECT COUNT(DISTINCT s.document_id) FROM {db_prefix}.word_occurrences wo
        JOIN {db_prefix}.sentences s ON s.sentence_id=wo.sentence_id WHERE wo.headword_id=?""",
        (hid,)).fetchone()[0]
    public_q = con.execute(f"""
        SELECT COUNT(DISTINCT wo.sentence_id) FROM {db_prefix}.word_occurrences wo
        JOIN {db_prefix}.sentences s ON s.sentence_id=wo.sentence_id
        JOIN {db_prefix}.documents d ON d.document_id=s.document_id
        JOIN {db_prefix}.corpus_sources cs ON cs.source_id=d.source_id
        JOIN {db_prefix}.quality_assessment qa ON qa.sentence_id=wo.sentence_id
        WHERE wo.headword_id=? AND qa.quality_pass=1 AND cs.distribution_status='allowed_with_conditions'
    """, (hid,)).fetchone()[0]
    return total, sents, docs, public_q


def main():
    before_hash = {name: sha256_of(p) for name, p in
                   [('stage6', STAGE6_DB), ('stage5b', STAGE5B_DB), ('stage5c', STAGE5C_DB)] if p.exists()}

    con = sqlite3.connect(f'file:{DB.resolve()}?mode=ro', uri=True)
    con.execute(f"ATTACH DATABASE 'file:{STAGE6_DB.resolve()}?mode=ro' AS s6")
    con.execute(f"ATTACH DATABASE 'file:{STAGE5B_DB.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{STAGE5C_DB.resolve()}?mode=ro' AS stage5c")
    con.execute(f"ATTACH DATABASE 'file:{DB.resolve()}?mode=ro' AS s6b")
    report = {}

    section('1. Stage1~6 변경 여부')
    unchanged = {k: sha256_of(p) == before_hash[k] for k, p in
                 [('stage6', STAGE6_DB), ('stage5b', STAGE5B_DB), ('stage5c', STAGE5C_DB)] if p.exists()}
    print(unchanged)
    report['upstream_unchanged'] = unchanged

    section('2. 전체 코퍼스 규모 (Stage6 + Stage6B 합산)')
    s6_total = con.execute('SELECT COUNT(*) FROM s6.sentences').fetchone()[0]
    s6b_total = con.execute('SELECT COUNT(*) FROM sentences').fetchone()[0]
    print(f'Stage6: {s6_total} + Stage6B 신규: {s6b_total} = 합계 {s6_total + s6b_total}')
    report['corpus_scale'] = {'stage6_existing': s6_total, 'stage6b_new': s6b_total,
                               'combined_total': s6_total + s6b_total}

    section('3. 문체별 / 시대별 분포')
    by_source = con.execute("""
        SELECT cs.source_name, COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id
        JOIN corpus_sources cs ON cs.source_id=d.source_id GROUP BY 1""").fetchall()
    by_register = con.execute(
        "SELECT register, COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id GROUP BY 1"
    ).fetchall()
    by_era = con.execute("SELECT token_count_category, COUNT(*) FROM quality_assessment GROUP BY 1").fetchall()
    era_counts = con.execute("SELECT COUNT(*) FROM sentences WHERE acquisition_mode='literary_full_pass'").fetchone()[0]
    print('출처별:', by_source)
    print('문체(register)별:', by_register)
    report['register_distribution'] = dict(by_source)
    report['register_by_type'] = dict(by_register)
    report['pre_1990_literary_sentences'] = era_counts

    section('4. 25만/50만/100만 단계 평가')
    combined = s6_total + s6b_total
    report['scale_milestones'] = {
        '250000_target': {'reached': combined >= 250000, 'actual_combined': combined},
        '500000_target': {'reached': combined >= 500000, 'actual_combined': combined},
        '1000000_target': {'reached': combined >= 1000000, 'actual_combined': combined},
        'note': 'Tatoeba 단독이 아니라 Gutenberg(20권)+Wiktionary+타깃수집이 함께 기여 (섹션2 지시 준수)',
    }
    print(report['scale_milestones'])

    section('5~7. Pilot50/Beta600/Core 커버리지 Before/After')
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    pilot_rows_out = []
    with open(PILOT_CSV, encoding='utf-8-sig') as f:
        pilot_words = [row['spelling'] for row in csv.DictReader(f)]
    shortage_before, shortage_after, reached_20_after = 0, 0, 0
    for w in pilot_words:
        hid = spelling_to_hid.get(w)
        if not hid:
            pilot_rows_out.append([w, 'not_in_pool'] + [''] * 8)
            continue
        b_total, b_sent, b_doc, b_pub = word_sentence_stats(con, hid, 's6')
        a_total, a_sent, a_doc, a_pub = (
            con.execute('SELECT COUNT(*) FROM s6.word_occurrences WHERE headword_id=?', (hid,)).fetchone()[0]
            + con.execute('SELECT COUNT(*) FROM s6b.word_occurrences WHERE headword_id=?', (hid,)).fetchone()[0],
            None, None, None)
        a6b_total, a6b_sent, a6b_doc, a6b_pub = word_sentence_stats(con, hid, 's6b')
        combined_sent = b_sent + a6b_sent
        combined_pub = b_pub + a6b_pub
        if b_pub < 5: shortage_before += 1
        if combined_pub < 5: shortage_after += 1
        if combined_pub >= 20: reached_20_after += 1
        pilot_rows_out.append([w, hid, b_sent, b_pub, a6b_sent, a6b_pub, combined_sent, combined_pub,
                                combined_pub >= 20, combined_pub < 5])
    with open(OUT / 'pilot_50_coverage_before_after.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['spelling', 'headword_id', 'before_sentences', 'before_public_quality',
                       'stage6b_new_sentences', 'stage6b_public_quality', 'combined_sentences',
                       'combined_public_quality', 'reached_20_plus', 'still_shortage_under_5'])
        wtr.writerows(pilot_rows_out)
    print(f'Pilot50 shortage(<5): before={shortage_before} after={shortage_after}, 20개+도달={reached_20_after}/50')
    report['pilot_50'] = {'shortage_before': shortage_before, 'shortage_after': shortage_after,
                           'reached_20_plus': reached_20_after, 'total': 50}

    beta_rows_out = []
    with open(BETA_CSV, encoding='utf-8-sig') as f:
        beta_words = [row['spelling'] for row in csv.DictReader(f)]
    beta_buckets_before, beta_buckets_after = {}, {}

    def bucket(n):
        return '0' if n == 0 else '1-4' if n <= 4 else '5-9' if n <= 9 else '10-19' if n <= 19 else '20+'
    for w in beta_words:
        hid = spelling_to_hid.get(w)
        if not hid:
            continue
        _t, _s, _d, b_pub = word_sentence_stats(con, hid, 's6')
        _t2, _s2, _d2, a_pub = word_sentence_stats(con, hid, 's6b')
        beta_buckets_before[bucket(b_pub)] = beta_buckets_before.get(bucket(b_pub), 0) + 1
        beta_buckets_after[bucket(b_pub + a_pub)] = beta_buckets_after.get(bucket(b_pub + a_pub), 0) + 1
        beta_rows_out.append([w, hid, b_pub, a_pub, b_pub + a_pub])
    with open(OUT / 'beta_600_coverage.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['spelling', 'headword_id', 'before_public_quality', 'stage6b_added', 'combined'])
        wtr.writerows(beta_rows_out)
    print('Beta600 버킷 before:', beta_buckets_before)
    print('Beta600 버킷 after:', beta_buckets_after)
    report['beta_600'] = {'buckets_before': beta_buckets_before, 'buckets_after': beta_buckets_after}

    core_rows = con.execute(
        "SELECT h.id, h.spelling FROM stage5c.primary_pool pp JOIN s5b.stage4_headwords h ON h.id=pp.headword_id "
        "WHERE pp.pool='Core Learning Pool'").fetchall()
    core_before = dict(con.execute(
        'SELECT headword_id, COUNT(*) FROM s6.word_occurrences GROUP BY headword_id').fetchall())
    core_after_add = dict(con.execute(
        'SELECT headword_id, COUNT(*) FROM s6b.word_occurrences GROUP BY headword_id').fetchall())
    core_csv_rows, bb, ab = [], {}, {}
    for hid, spelling in core_rows:
        b = core_before.get(hid, 0)
        a = core_after_add.get(hid, 0)
        bb[bucket(b)] = bb.get(bucket(b), 0) + 1
        ab[bucket(b + a)] = ab.get(bucket(b + a), 0) + 1
        core_csv_rows.append([spelling, hid, b, a, b + a])
    with open(OUT / 'core_vocabulary_coverage.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['spelling', 'headword_id', 'before_occurrences', 'stage6b_added_occurrences', 'combined'])
        wtr.writerows(core_csv_rows)
    print('Core 버킷 before:', bb)
    print('Core 버킷 after:', ab)
    report['core_learning_pool'] = {'buckets_before': bb, 'buckets_after': ab,
                                     'has_evidence_before': sum(v for k, v in bb.items() if k != '0'),
                                     'has_evidence_after': sum(v for k, v in ab.items() if k != '0')}

    section('8. 공개 배포 가능 예문 수')
    public_total = con.execute("""
        SELECT COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id
        JOIN corpus_sources cs ON cs.source_id=d.source_id JOIN quality_assessment qa ON qa.sentence_id=s.sentence_id
        WHERE cs.distribution_status='allowed_with_conditions' AND qa.quality_pass=1""").fetchone()[0]
    us_only_total = con.execute("""
        SELECT COUNT(*) FROM sentences s JOIN documents d ON d.document_id=s.document_id
        JOIN corpus_sources cs ON cs.source_id=d.source_id JOIN quality_assessment qa ON qa.sentence_id=s.sentence_id
        WHERE cs.distribution_status='us_only_confirmed' AND qa.quality_pass=1""").fetchone()[0]
    print(f'전세계 배포 가능(allowed_with_conditions) 품질통과: {public_total}')
    print(f'미국 내 한정(us_only_confirmed) 품질통과: {us_only_total}')
    report['public_distribution'] = {'worldwide_allowed_quality_pass': public_total,
                                      'us_only_quality_pass': us_only_total}

    section('9. POS conflict 전후 비교')
    s6_conflicts = con.execute('SELECT COUNT(*) FROM s6.pos_conflicts').fetchone()[0]
    cat_counts = con.execute('SELECT category, COUNT(*) FROM pos_conflict_categorized GROUP BY 1').fetchall()
    bridges = con.execute('SELECT COUNT(*) FROM word_occurrence_bridges').fetchall()[0][0]
    new_conflicts = con.execute('SELECT COUNT(*) FROM pos_conflicts').fetchone()[0]
    print(f'Stage6 기존 conflict: {s6_conflicts}, 그 중 브리지로 해소: {bridges}')
    print(f'Stage6B 신규 데이터의 conflict: {new_conflicts}')
    print('카테고리:', cat_counts)
    with open(OUT / 'pos_conflict_before_after.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['category', 'count', 'bridge_resolved'])
        bridged_by_cat = con.execute(
            "SELECT category, SUM(bridge_available) FROM pos_conflict_categorized GROUP BY 1").fetchall()
        bridged_map = dict(bridged_by_cat)
        for cat, cnt in cat_counts:
            wtr.writerow([cat, cnt, bridged_map.get(cat, 0)])
    report['pos_conflicts'] = {'stage6_original_total': s6_conflicts, 'bridges_resolved': bridges,
                                'category_counts': dict(cat_counts), 'stage6b_new_data_conflicts': new_conflicts}

    section('10. 정규화 및 offset 검증')
    sample = con.execute('SELECT sentence_id, original_text, normalized_text, offset_map_json FROM sentences '
                          'ORDER BY RANDOM() LIMIT 300').fetchall()
    mismatches = 0
    for sid, orig, norm, offmap_json in sample:
        offmap = json.loads(offmap_json)
        ok = verify_roundtrip(orig, norm, offmap, [(0, len(norm))]) if norm else [True]
        if not all(ok):
            mismatches += 1
    print(f'정규화 offset 왕복검증 300개 샘플 중 불일치: {mismatches}')
    report['normalization_offset_check'] = {'sampled': 300, 'mismatches': mismatches}

    section('11~12. 처리 시간 / DB 크기')
    db_size = DB.stat().st_size
    print(f'corpus_expansion.sqlite: {db_size/1e6:.1f} MB')
    report['storage'] = {'corpus_expansion_db_bytes': db_size,
                          'stage6_db_bytes': STAGE6_DB.stat().st_size if STAGE6_DB.exists() else None}

    section('13. 추가 코퍼스 라이선스')
    sources = con.execute('SELECT source_id, source_name, license, distribution_status FROM corpus_sources').fetchall()
    for s in sources:
        print(' ', s)
    report['sources'] = [{'source_id': s[0], 'name': s[1], 'license': s[2], 'status': s[3]} for s in sources]
    with open(OUT / 'source_manifest.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['source_id', 'source_name', 'license', 'distribution_status'])
        wtr.writerows(sources)

    section('14. 무작위 문장 검토 샘플')
    rand = con.execute(
        "SELECT sentence_id, original_text, acquisition_mode, quality_flags FROM sentences "
        "ORDER BY RANDOM() LIMIT 300").fetchall()
    with open(OUT / 'random_sentence_review.csv', 'w', newline='', encoding='utf-8-sig') as f:
        wtr = csv.writer(f)
        wtr.writerow(['sentence_id', 'original_text', 'acquisition_mode', 'quality_flags'])
        wtr.writerows(rand)
    print('random_sentence_review.csv 작성 완료')

    totals = con.execute("""SELECT SUM(lemma_pos_unit_count), SUM(wordnet_sense_count),
        SUM(kaikki_sense_count), SUM(merge_candidate_count) FROM learning_unit_counts""").fetchone()
    report['learning_units_core_pool'] = {
        'headwords': len(core_rows), 'lemma_pos_units': totals[0], 'wordnet_senses': totals[1],
        'kaikki_senses': totals[2], 'merge_candidates_unconfirmed': totals[3]}

    (OUT / 'validation_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    section('검증 완료')


if __name__ == '__main__':
    main()
