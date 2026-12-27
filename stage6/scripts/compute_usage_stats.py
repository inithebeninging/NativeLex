"""Stage 6 sections 9-11: Core/Unresolved pool usage evidence, Pilot 50 coverage, and the
public-distribution export gate. Absence from the corpus is never treated as invalidity -- a
headword with zero occurrences is reported as 'no_corpus_evidence_yet', not excluded or marked
invalid (section 9's explicit instruction).
"""
import csv
import json
from pathlib import Path


def pool_usage_stats(con, pool_name):
    rows = con.execute("""
        SELECT pc.headword_id, h.spelling FROM stage5c.primary_pool pc
        JOIN s5b.stage4_headwords h ON h.id = pc.headword_id WHERE pc.pool = ?
    """, (pool_name,)).fetchall()
    total = len(rows)
    out = []
    no_evidence = 0
    for hid, spelling in rows:
        occ = con.execute('SELECT COUNT(*) FROM word_occurrences WHERE headword_id=?', (hid,)).fetchone()[0]
        if occ == 0:
            no_evidence += 1
            continue
        sent_cnt = con.execute(
            'SELECT COUNT(DISTINCT sentence_id) FROM word_occurrences WHERE headword_id=?', (hid,)).fetchone()[0]
        doc_cnt = con.execute("""
            SELECT COUNT(DISTINCT s.document_id) FROM word_occurrences wo
            JOIN sentences s ON s.sentence_id = wo.sentence_id WHERE wo.headword_id=?""", (hid,)).fetchone()[0]
        src_cnt = con.execute("""
            SELECT COUNT(DISTINCT d.source_id) FROM word_occurrences wo
            JOIN sentences s ON s.sentence_id = wo.sentence_id
            JOIN documents d ON d.document_id = s.document_id WHERE wo.headword_id=?""", (hid,)).fetchone()[0]
        registers = con.execute("""
            SELECT DISTINCT d.register FROM word_occurrences wo
            JOIN sentences s ON s.sentence_id = wo.sentence_id
            JOIN documents d ON d.document_id = s.document_id WHERE wo.headword_id=?""", (hid,)).fetchall()
        pos_counts = con.execute(
            'SELECT pos, COUNT(*) FROM word_occurrences WHERE headword_id=? GROUP BY pos', (hid,)).fetchall()
        ne_count = con.execute(
            'SELECT COUNT(*) FROM word_occurrences WHERE headword_id=? AND named_entity_flag=1',
            (hid,)).fetchone()[0]
        surface_counts = con.execute(
            'SELECT original_surface, COUNT(*) FROM word_occurrences WHERE headword_id=? '
            'GROUP BY original_surface ORDER BY 2 DESC', (hid,)).fetchall()
        out.append({
            'headword_id': hid, 'spelling': spelling, 'occurrences': occ,
            'distinct_sentences': sent_cnt, 'distinct_documents': doc_cnt, 'distinct_sources': src_cnt,
            'register_diversity': len(registers), 'pos_breakdown': dict(pos_counts),
            'general_use_count': occ - ne_count, 'named_entity_use_count': ne_count,
            'surface_form_breakdown': dict(surface_counts),
        })
    repeated_single_source = sum(1 for r in out if r['distinct_sources'] == 1 and r['occurrences'] > 1)
    multi_source = sum(1 for r in out if r['distinct_sources'] > 1)
    return {
        'pool': pool_name, 'total_headwords': total, 'no_corpus_evidence_yet': no_evidence,
        'has_corpus_evidence': len(out),
        'repeated_in_single_source_only': repeated_single_source, 'appears_in_multiple_sources': multi_source,
        'detail_rows': out,
    }


def pilot_50_coverage(con, pilot_csv_path):
    with open(pilot_csv_path, encoding='utf-8-sig') as f:
        pilot_words = [row['spelling'] for row in csv.DictReader(f)]
    rows = []
    for spelling in pilot_words:
        hid = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (spelling,)).fetchone()
        if not hid:
            rows.append({'spelling': spelling, 'status': 'not_in_headword_pool'})
            continue
        hid = hid[0]
        occs = con.execute("""
            SELECT wo.sentence_id, wo.matching_method, wo.pos, wo.confidence, s.original_text, s.document_id
            FROM word_occurrences wo JOIN sentences s ON s.sentence_id=wo.sentence_id
            WHERE wo.headword_id=?""", (hid,)).fetchall()
        total_sentences = len(occs)
        exact_count = sum(1 for o in occs if o[1] in ('exact_surface', 'exact_lemma'))
        known_pos = {r[0] for r in con.execute(
            "SELECT standardized_pos FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? "
            "AND register_tags_suppressed=0", (hid,))}
        pos_match_map = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                          'ADJ': 'adjective', 'ADV': 'adverb'}
        pos_matching = sum(1 for o in occs if pos_match_map.get(o[2]) in known_pos) if known_pos else None
        quality_pass_count = 0
        doc_ids, public_count, examples = set(), 0, []
        for sid, method, pos, conf, text, doc_id in occs:
            qp = con.execute('SELECT quality_pass FROM quality_assessment WHERE sentence_id=?', (sid,)).fetchone()
            if qp and qp[0]:
                quality_pass_count += 1
                if len(examples) < 5 and text not in examples:
                    examples.append(text)
            doc_ids.add(doc_id)
        misses = [o for o in occs if o[3] == 'low']
        rows.append({
            'spelling': spelling, 'status': 'found', 'total_sentences_found': total_sentences,
            'exact_match_sentences': exact_count, 'pos_matching_sentences': pos_matching,
            'quality_pass_sentences': quality_pass_count, 'distinct_documents': len(doc_ids),
            'low_confidence_possible_mismatches': len(misses),
            'representative_examples': examples[:5],
            'sentence_shortage': total_sentences < 5,
        })
    return rows


def build(con, report, pilot_csv_path):
    report['core_pool_usage'] = {k: v for k, v in pool_usage_stats(con, 'Core Learning Pool').items()
                                  if k != 'detail_rows'}
    report['unresolved_pool_usage'] = {k: v for k, v in pool_usage_stats(con, 'Unresolved Pool').items()
                                        if k != 'detail_rows'}
    report['pilot_50_coverage_summary'] = {
        'words_checked': 50,
        'words_with_sentence_shortage': None,  # filled by caller after writing CSV
    }


if __name__ == '__main__':
    import argparse
    import sqlite3
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus.sqlite'))
    parser.add_argument('--stage5b-db', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    parser.add_argument('--stage5c-db', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite')
    parser.add_argument('--pilot-csv', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5c' / 'output' / 'pilot_50.csv')
    args = parser.parse_args()
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5c_db.resolve()}?mode=ro' AS stage5c")
    rep = {}
    core = pool_usage_stats(con, 'Core Learning Pool')
    unresolved = pool_usage_stats(con, 'Unresolved Pool')
    pilot = pilot_50_coverage(con, args.pilot_csv)
    print(json.dumps({'core_summary': {k: v for k, v in core.items() if k != 'detail_rows'},
                       'unresolved_summary': {k: v for k, v in unresolved.items() if k != 'detail_rows'},
                       'pilot_shortage_count': sum(1 for r in pilot if r.get('sentence_shortage'))},
                      ensure_ascii=False, indent=2))
