import csv
import json
import random
from pathlib import Path

import connect

OUT = Path(__file__).resolve().parent.parent / 'output'
random.seed(7)


def export_corrected_core_pool(out_con):
    rows = out_con.execute(
        "SELECT headword_id, spelling, category_v2, prior_primary_pool, changed_from_v1, basis "
        "FROM corrected_pool_assignment WHERE category_v2 IN "
        "('현대_일반_영어_학습_후보','상급_일반_어휘','기초단어의_심화의미') ORDER BY spelling").fetchall()
    path = OUT / 'corrected_core_pool.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['headword_id', 'spelling', 'category_v2', 'prior_primary_pool', 'changed_from_v1', 'basis'])
        w.writerows(rows)
    return len(rows)


def export_corpus_ready_pool(out_con):
    rows = out_con.execute(
        "SELECT cr.headword_id, cr.spelling, cr.distinct_sentences, cr.exact_occurrences, cpa.category_v2 "
        "FROM corpus_ready_pool cr JOIN corrected_pool_assignment cpa ON cpa.headword_id=cr.headword_id "
        "ORDER BY cr.distinct_sentences DESC").fetchall()
    path = OUT / 'corpus_ready_pool.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['headword_id', 'spelling', 'distinct_sentences', 'exact_occurrences', 'category_v2'])
        w.writerows(rows)
    return len(rows)


def export_removed_from_core(out_con):
    rows = out_con.execute(
        "SELECT headword_id, spelling, category_v2, basis FROM corrected_pool_assignment "
        "WHERE prior_primary_pool='Core Learning Pool' AND changed_from_v1=1 ORDER BY category_v2, spelling").fetchall()
    path = OUT / 'removed_from_core_with_reasons.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['headword_id', 'spelling', 'new_category_v2', 'basis'])
        w.writerows(rows)
    return len(rows)


def export_beta600_revised(out_con):
    rows = out_con.execute(
        "SELECT rank, headword_id, spelling, category_v2, total_score FROM beta600_v2 "
        "WHERE selection_method='diversity_aware' ORDER BY rank").fetchall()
    path = OUT / 'beta_600_revised.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['rank', 'headword_id', 'spelling', 'category_v2', 'total_score'])
        w.writerows(rows)
    return len(rows)


def export_beta_before_after(con, out_con):
    old_csv = connect.ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv'
    old_rank = {}
    with open(old_csv, encoding='utf-8-sig') as f:
        for i, row in enumerate(csv.DictReader(f), start=1):
            old_rank[row['spelling']] = i
    new_rows = out_con.execute(
        "SELECT rank, spelling, category_v2 FROM beta600_v2 WHERE selection_method='diversity_aware'").fetchall()
    path = OUT / 'beta_before_after.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'old_rank', 'new_rank', 'new_category_v2', 'status'])
        new_spellings = {r[1] for r in new_rows}
        for rank, spelling, cat in new_rows:
            status = 'kept' if spelling in old_rank else 'added'
            w.writerow([spelling, old_rank.get(spelling), rank, cat, status])
        for spelling, orank in old_rank.items():
            if spelling not in new_spellings:
                w.writerow([spelling, orank, None, None, 'removed'])
    return path


def export_beta_random_100(out_con):
    rows = out_con.execute(
        "SELECT rank, headword_id, spelling, category_v2, total_score FROM beta600_v2 "
        "WHERE selection_method='diversity_aware'").fetchall()
    sample = random.sample(rows, min(100, len(rows)))
    sample.sort(key=lambda r: r[0])
    path = OUT / 'beta_random_100_review.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['rank', 'headword_id', 'spelling', 'category_v2', 'total_score', 'human_quality_ok_blank_for_review'])
        for r in sample:
            w.writerow(list(r) + [''])
    return len(sample)


def export_sense_gold_review(out_con):
    rows = out_con.execute("SELECT * FROM sense_gold_review ORDER BY stratum, spelling").fetchall()
    cols = [d[1] for d in out_con.execute("PRAGMA table_info(sense_gold_review)")]
    path = OUT / 'sense_gold_review_200.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(cols)
        w.writerows(rows)
    return len(rows)


def export_public_example_coverage(out_con):
    rows = out_con.execute("""
        SELECT spelling,
               SUM(CASE WHEN profile='research' THEN 1 ELSE 0 END) research_n,
               SUM(CASE WHEN profile='public_post_filter' THEN 1 ELSE 0 END) post_n,
               SUM(CASE WHEN profile='public_pre_filter' THEN 1 ELSE 0 END) pre_n
        FROM example_profile_selection GROUP BY spelling ORDER BY spelling
    """).fetchall()
    path = OUT / 'public_example_coverage.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'research_profile_count', 'public_post_filter_count', 'public_pre_filter_count'])
        w.writerows(rows)
    return len(rows)


def export_research_vs_public_mmr(out_con):
    rows = out_con.execute("""
        SELECT spelling,
               SUM(CASE WHEN profile='public_post_filter' THEN 1 ELSE 0 END) post_n,
               SUM(CASE WHEN profile='public_pre_filter' THEN 1 ELSE 0 END) pre_n
        FROM example_profile_selection GROUP BY spelling HAVING post_n != pre_n ORDER BY spelling
    """).fetchall()
    path = OUT / 'research_vs_public_mmr.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'public_post_filter_count', 'public_pre_filter_count', 'difference'])
        for spelling, post_n, pre_n in rows:
            w.writerow([spelling, post_n, pre_n, pre_n - post_n])
    return len(rows)


def export_collocation_quality_review(out_con):
    rows = out_con.execute(
        "SELECT phrase_or_pair, low_value_pattern, final_status FROM collocation_quality_flags "
        "WHERE final_status != 'kept' ORDER BY final_status, phrase_or_pair").fetchall()
    path = OUT / 'collocation_quality_review.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['phrase', 'low_value_pattern', 'final_status'])
        w.writerows(rows)
    return len(rows)


def run():
    con = connect.connect()
    import sqlite3
    out_con = sqlite3.connect(OUT / 'stage7b.sqlite')
    rep = {
        'corrected_core_pool': export_corrected_core_pool(out_con),
        'corpus_ready_pool': export_corpus_ready_pool(out_con),
        'removed_from_core': export_removed_from_core(out_con),
        'beta_600_revised': export_beta600_revised(out_con),
        'beta_before_after': str(export_beta_before_after(con, out_con)),
        'beta_random_100': export_beta_random_100(out_con),
        'sense_gold_review_200': export_sense_gold_review(out_con),
        'public_example_coverage': export_public_example_coverage(out_con),
        'research_vs_public_mmr': export_research_vs_public_mmr(out_con),
        'collocation_quality_review': export_collocation_quality_review(out_con),
    }
    con.close()
    out_con.close()
    return rep


if __name__ == '__main__':
    print(json.dumps(run(), ensure_ascii=False, indent=2))
