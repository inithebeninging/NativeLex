"""Stage 7 Phase C: Core Learning Pool (54,989 headwords) -- LOW-COST coverage/statistics only.
Explicitly forbidden here: full embedding computation, final MMR selection, or per-sentence
quality scoring for the whole pool. This script only aggregates existing word_occurrences counts
(already-built inverted index, cheap COUNT/GROUP BY) across both shards via a single batched
query, not 54,989 separate per-word queries.
"""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
BUCKETS = [('0', 0, 0), ('1-4', 1, 4), ('5-9', 5, 9), ('10-19', 10, 19), ('20+', 20, None)]


def _bucket(n):
    for label, lo, hi in BUCKETS:
        if hi is None and n >= lo:
            return label
        if lo <= n <= (hi if hi is not None else n):
            return label
    return '0'


def run(con, out_con):
    core_ids = [r[0] for r in con.execute(
        "SELECT headword_id FROM stage5c.primary_pool WHERE pool='Core Learning Pool'")]
    spelling_by_hid = dict(con.execute('SELECT id, spelling FROM s5b.stage4_headwords'))

    counts = {hid: dict(total=0, exact=0, sentences=set()) for hid in core_ids}
    core_set = set(core_ids)
    for shard, tbl in (('s6', 'word_occurrences'), ('s6b', 's6b.word_occurrences')):
        cur = con.execute(f'SELECT headword_id, sentence_id, matching_method FROM {tbl}')
        for hid, sid, method in cur:
            if hid not in core_set:
                continue
            c = counts[hid]
            c['total'] += 1
            if method.startswith('exact'):
                c['exact'] += 1
            c['sentences'].add((shard, sid))

    rows = []
    bucket_dist = {label: 0 for label, _, _ in BUCKETS}
    for hid in core_ids:
        c = counts[hid]
        n_sent = len(c['sentences'])
        rows.append((hid, spelling_by_hid.get(hid, ''), c['total'], c['exact'], n_sent,
                      int(n_sent > 0)))
        bucket_dist[_bucket(n_sent)] += 1

    out_con.executemany('INSERT OR REPLACE INTO core_coverage_stats VALUES (?,?,?,?,?,?)', rows)
    out_con.commit()

    zero_coverage = bucket_dist['0']
    report = {
        'core_pool_size': len(core_ids),
        'bucket_distribution': bucket_dist,
        'zero_coverage_count': zero_coverage,
        'zero_coverage_ratio': round(zero_coverage / len(core_ids), 4) if core_ids else None,
        'stage6b_prior_finding': '17,028/54,989 (31%) zero-coverage (Stage6B 자체 보고)',
        'note': 'exact/casefold 구분 포함, embedding 미사용, 1회 배치 쿼리로 산출 (54,989회 개별 쿼리 아님)',
    }
    return report


def export_csv(out_con, path):
    rows = out_con.execute(
        'SELECT spelling, total_occurrences, exact_occurrences, distinct_sentences, has_any_candidate '
        'FROM core_coverage_stats ORDER BY distinct_sentences DESC').fetchall()
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'total_occurrences', 'exact_occurrences', 'distinct_sentences', 'has_any_candidate'])
        w.writerows(rows)
    return len(rows)


if __name__ == '__main__':
    import sys
    import time
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    t0 = time.time()
    rep = run(con, out_con)
    rep['elapsed_sec'] = round(time.time() - t0, 2)
    n_csv = export_csv(out_con, ROOT / 'stage7' / 'output' / 'core_pool_coverage.csv')
    rep['csv_rows'] = n_csv
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
