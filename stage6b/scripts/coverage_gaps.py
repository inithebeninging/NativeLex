"""Stage 6B section 3: coverage-gap analysis over Stage 6's existing corpus.sqlite (read-only
ATTACH). Buckets every Core Learning Pool headword by example count, separating total
occurrence count from the subset that both passed Stage 6's quality filter AND sits in a
publicly-distributable sentence. Pilot 50 shortage words and Beta 600 members are flagged as
priority targets; the full gap word list (and their known inflected surface forms, so a single
streaming pass can look for 'eat'/'eats'/'ate'/'eating' together) is written out for the
targeted-acquisition step to consume in one pass -- not one lookup per word.
"""
import csv
import json
from pathlib import Path

BUCKETS = [('0', 0, 0), ('1-4', 1, 4), ('5-9', 5, 9), ('10-19', 10, 19), ('20+', 20, None)]


def bucket_of(n):
    for name, lo, hi in BUCKETS:
        if n >= lo and (hi is None or n <= hi):
            return name
    return '0'


def build(con, pilot_csv, beta_csv):
    pilot_words = set()
    if Path(pilot_csv).exists():
        with open(pilot_csv, encoding='utf-8-sig') as f:
            pilot_words = {row['spelling'] for row in csv.DictReader(f)}
    beta_words = set()
    if Path(beta_csv).exists():
        with open(beta_csv, encoding='utf-8-sig') as f:
            beta_words = {row['spelling'] for row in csv.DictReader(f)}

    core_rows = con.execute("""
        SELECT h.id, h.spelling FROM stage5c.primary_pool pp
        JOIN s5b.stage4_headwords h ON h.id = pp.headword_id WHERE pp.pool='Core Learning Pool'
    """).fetchall()

    occ_counts = dict(con.execute(
        'SELECT headword_id, COUNT(*) FROM s6.word_occurrences GROUP BY headword_id').fetchall())
    quality_public_counts = dict(con.execute("""
        SELECT wo.headword_id, COUNT(*) FROM s6.word_occurrences wo
        JOIN s6.sentences s ON s.sentence_id = wo.sentence_id
        JOIN s6.documents d ON d.document_id = s.document_id
        JOIN s6.corpus_sources cs ON cs.source_id = d.source_id
        JOIN s6.quality_assessment qa ON qa.sentence_id = wo.sentence_id
        WHERE qa.quality_pass = 1 AND cs.distribution_status = 'allowed_with_conditions'
        GROUP BY wo.headword_id""").fetchall())

    # Inflected surface forms of each base headword (e.g. base 'eat' -> 'eats'/'ate'/'eating'),
    # so the targeted-acquisition pass can search for ANY of a word's forms in one go.
    forms_by_base_hid = {}
    for form_hid, base_hid, form_spelling in con.execute(
            "SELECT iv.headword_id, iv.base_headword_id, h.spelling FROM stage5c.inflection_v2 iv "
            "JOIN s5b.stage4_headwords h ON h.id = iv.headword_id "
            "WHERE iv.is_inflected_surface_form=1 AND iv.base_headword_id IS NOT NULL"):
        forms_by_base_hid.setdefault(base_hid, []).append(form_spelling)

    gap_rows, bucket_counts = [], {b[0]: 0 for b in BUCKETS}
    priority_words, priority_forms = [], {}
    for hid, spelling in core_rows:
        total = occ_counts.get(hid, 0)
        public_quality = quality_public_counts.get(hid, 0)
        bucket = bucket_of(total)
        bucket_counts[bucket] += 1
        is_priority = spelling in pilot_words or spelling in beta_words or bucket in ('0', '1-4')
        gap_rows.append((hid, spelling, total, public_quality, bucket, spelling in pilot_words,
                          spelling in beta_words))
        if is_priority and public_quality < 20:
            priority_words.append(spelling)
            priority_forms[spelling] = forms_by_base_hid.get(hid, [])

    return {'bucket_counts': bucket_counts, 'gap_rows': gap_rows,
            'priority_words': sorted(set(priority_words)), 'priority_forms': priority_forms,
            'core_total': len(core_rows)}


if __name__ == '__main__':
    import argparse
    import sqlite3
    ROOT = Path(__file__).resolve().parent.parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument('--stage6-db', type=Path, default=ROOT / 'stage6' / 'output' / 'corpus.sqlite')
    parser.add_argument('--stage5c-db', type=Path, default=ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite')
    parser.add_argument('--stage5b-db', type=Path, default=ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    parser.add_argument('--pilot-csv', type=Path, default=ROOT / 'stage5c' / 'output' / 'pilot_50.csv')
    parser.add_argument('--beta-csv', type=Path, default=ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv')
    parser.add_argument('--out-json', type=Path, default=Path('output/coverage_gaps.json'))
    args = parser.parse_args()
    con = sqlite3.connect(f'file:{args.stage6_db.resolve()}?mode=ro', uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage6_db.resolve()}?mode=ro' AS s6")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5c_db.resolve()}?mode=ro' AS stage5c")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    result = build(con, args.pilot_csv, args.beta_csv)
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps({
        'bucket_counts': result['bucket_counts'], 'priority_words': result['priority_words'],
        'priority_forms': result['priority_forms'], 'core_total': result['core_total'],
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    with open('output/core_vocabulary_coverage_gaps.csv', 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'total_occurrences', 'public_quality_occurrences', 'bucket',
                     'in_pilot_50', 'in_beta_600'])
        w.writerows(result['gap_rows'])
    print(json.dumps({'bucket_counts': result['bucket_counts'], 'priority_word_count': len(result['priority_words'])},
                      ensure_ascii=False, indent=2))
