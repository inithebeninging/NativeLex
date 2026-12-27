"""Produces the Stage7 deliverable files: {phase}_examples.jsonl, {phase}_collocations.jsonl,
{phase}_chunks.jsonl, plus the CSV review files used by validate.py and the final report."""
import csv
import json
from pathlib import Path

import schema
import unified_corpus

ROOT = Path(__file__).resolve().parent.parent.parent
OUT = ROOT / 'stage7' / 'output'


def _sentence_text(con, shard, sentence_id):
    tbl = 'sentences' if shard == 's6' else 's6b.sentences'
    row = con.execute(f'SELECT original_text FROM {tbl} WHERE sentence_id=?', (sentence_id,)).fetchone()
    return row[0] if row else None


def export_examples(con, out_con, phase, mmr_lambda=0.7):
    rows = out_con.execute(
        'SELECT se.headword_id, c.spelling, se.rank, se.mmr_score, se.quality_component, '
        'se.diversity_penalty_component, c.source_shard, c.sentence_id, c.original_surface, '
        'c.lemma, c.pos, c.token_index, c.char_start, c.char_end, c.matching_method, '
        'c.review_status, c.distribution_status, s.total_score, s.estimated_fields_json, '
        'sd.final_sense_id, sd.final_status, sd.baseline_sense_id, sd.enhanced_sense_id, '
        'sd.enhanced_margin, qp.supported_blank_types_json, qp.collocation_span_json, '
        'qp.chunk_span_json, qp.multi_span_json '
        'FROM selected_examples se '
        'JOIN example_candidates c ON c.id = se.candidate_id '
        'JOIN example_scores s ON s.candidate_id = c.id '
        'LEFT JOIN sense_disambiguation sd ON sd.candidate_id = c.id '
        'LEFT JOIN question_prep qp ON qp.selected_example_id = se.id '
        'WHERE se.phase=? AND se.mmr_lambda=? ORDER BY c.spelling, se.rank',
        (phase, mmr_lambda)).fetchall()
    out_path = OUT / f'{phase}_examples.jsonl'
    with open(out_path, 'w', encoding='utf-8') as f:
        for r in rows:
            text = _sentence_text(con, r[6], r[7])
            rec = dict(
                headword_id=r[0], spelling=r[1], rank=r[2], mmr_score=round(r[3], 4),
                quality_component=round(r[4], 4), diversity_penalty_component=round(r[5], 4),
                source_shard=r[6], sentence_id=r[7], sentence_text=text,
                target_surface=r[8], target_lemma=r[9], pos=r[10], token_index=r[11],
                char_start=r[12], char_end=r[13], matching_method=r[14], review_status=r[15],
                distribution_status=r[16], quality_total_score=round(r[17], 2),
                estimated_fields=json.loads(r[18]), final_sense_id=r[19],
                sense_status=r[20], baseline_sense_id=r[21], enhanced_sense_id=r[22],
                enhanced_margin=round(r[23], 4) if r[23] is not None else None,
                supported_blank_types=json.loads(r[24]) if r[24] else [],
                collocation_spans=json.loads(r[25]) if r[25] else [],
                chunk_spans=json.loads(r[26]) if r[26] else [],
                multi_spans=json.loads(r[27]) if r[27] else [])
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    return {'file': str(out_path), 'rows': len(rows)}


def export_collocations(out_con, phase, min_occ=5):
    rows = out_con.execute(
        'SELECT headword_id, pattern_type, head_lemma, dependent_lemma, '
        'general_population_occurrence_count, general_population_sentence_count, '
        'discovery_only_occurrence_count, pmi, logdice, low_frequency_pmi_risk_flag, '
        'confidence, review_status, representative_shard, representative_sentence_id '
        'FROM collocations WHERE phase=? AND min_occurrence_threshold=? '
        'ORDER BY logdice DESC', (phase, min_occ)).fetchall()
    out_path = OUT / f'{phase}_collocations.jsonl'
    with open(out_path, 'w', encoding='utf-8') as f:
        for r in rows:
            rec = dict(headword_id=r[0], pattern_type=r[1], head_lemma=r[2], dependent_lemma=r[3],
                        general_population_occurrence_count=r[4], general_population_sentence_count=r[5],
                        discovery_only_occurrence_count=r[6], pmi=round(r[7], 3) if r[7] is not None else None,
                        logdice=round(r[8], 3) if r[8] is not None else None,
                        low_frequency_pmi_risk_flag=bool(r[9]), confidence=r[10], review_status=r[11],
                        representative_shard=r[12], representative_sentence_id=r[13])
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    return {'file': str(out_path), 'rows': len(rows)}


def export_chunks(out_con, phase):
    rows = out_con.execute(
        'SELECT phrase, ngram_size, pattern_type, origin, occurrence_count, sentence_count, '
        'confirmed, min_occurrence_for_confirmation, slot_substitution_json, representative_shard, '
        'representative_sentence_id FROM chunks WHERE phase=? ORDER BY occurrence_count DESC',
        (phase,)).fetchall()
    out_path = OUT / f'{phase}_chunks.jsonl'
    with open(out_path, 'w', encoding='utf-8') as f:
        for r in rows:
            rec = dict(phrase=r[0], ngram_size=r[1], pattern_type=r[2], origin=r[3],
                        occurrence_count=r[4], sentence_count=r[5], confirmed=bool(r[6]),
                        min_occurrence_for_confirmation=r[7],
                        surface_variants=json.loads(r[8]) if r[8] else [],
                        representative_shard=r[9], representative_sentence_id=r[10])
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    return {'file': str(out_path), 'rows': len(rows)}


def export_sense_review_csv(out_con, phase=None):
    """Combined across all phases run so far -- this is a single standing deliverable, not
    per-phase (re-running export for beta_600 must not silently overwrite pilot_50's rows)."""
    rows = out_con.execute(
        'SELECT c.phase, c.spelling, c.sentence_id, sd.baseline_sense_id, sd.enhanced_sense_id, '
        'round(sd.enhanced_margin,4), sd.pos_agreement, sd.final_status '
        'FROM sense_disambiguation sd JOIN example_candidates c ON c.id=sd.candidate_id '
        'ORDER BY c.phase, c.spelling').fetchall()
    out_path = OUT / 'sense_disambiguation_review.csv'
    with open(out_path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['phase', 'spelling', 'sentence_id', 'baseline_sense_id', 'enhanced_sense_id',
                     'enhanced_margin', 'pos_agreement', 'final_status'])
        w.writerows(rows)
    return {'file': str(out_path), 'rows': len(rows)}


def export_ranking_comparison_csv(out_con, phase=None):
    rows = out_con.execute(
        'SELECT s.phase, c.spelling, s.mmr_lambda, COUNT(*), '
        'ROUND(AVG(sc.total_score),2), COUNT(DISTINCT COALESCE(sd.final_sense_id, sd.baseline_sense_id)) '
        'FROM selected_examples s '
        'JOIN example_candidates c ON c.id=s.candidate_id '
        'JOIN example_scores sc ON sc.candidate_id = c.id '
        'LEFT JOIN sense_disambiguation sd ON sd.candidate_id = c.id '
        'GROUP BY s.phase, c.spelling, s.mmr_lambda ORDER BY s.phase, c.spelling, s.mmr_lambda').fetchall()
    out_path = OUT / 'ranking_comparison.csv'
    with open(out_path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['phase', 'spelling', 'mmr_lambda', 'selected_count', 'avg_quality_score', 'distinct_senses_covered'])
        w.writerows(rows)
    return {'file': str(out_path), 'rows': len(rows)}


def export_collocation_review_csv(out_con, phase=None):
    rows = out_con.execute(
        'SELECT phase, headword_id, pattern_type, head_lemma, dependent_lemma, min_occurrence_threshold, '
        'general_population_occurrence_count, round(pmi,3), round(logdice,3), '
        'low_frequency_pmi_risk_flag, review_status FROM collocations '
        'ORDER BY phase, headword_id, min_occurrence_threshold').fetchall()
    out_path = OUT / 'collocation_review.csv'
    with open(out_path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['phase', 'headword_id', 'pattern_type', 'head_lemma', 'dependent_lemma',
                     'min_occurrence_threshold', 'general_population_occurrence_count', 'pmi',
                     'logdice', 'low_frequency_pmi_risk_flag', 'review_status'])
        w.writerows(rows)
    return {'file': str(out_path), 'rows': len(rows)}


def export_boundary_cases_csv(out_con, phase=None):
    """Cases worth human review: casefold-unconfirmed matches, POS-conflict/bridged occurrences,
    sense_candidates/review_required disambiguation. Combined across all phases run so far."""
    rows = out_con.execute(
        "SELECT c.phase, c.spelling, c.sentence_id, 'candidate_review_status' as kind, c.review_status as detail "
        "FROM example_candidates c WHERE c.review_status != 'auto_ok' "
        "UNION ALL "
        "SELECT c.phase, c.spelling, c.sentence_id, 'sense_' || sd.final_status, "
        "COALESCE(sd.baseline_sense_id,'') || '|' || COALESCE(sd.enhanced_sense_id,'') "
        "FROM sense_disambiguation sd JOIN example_candidates c ON c.id=sd.candidate_id "
        "WHERE sd.final_status IN ('sense_candidates','review_required')").fetchall()
    out_path = OUT / 'boundary_cases_review.csv'
    with open(out_path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['phase', 'spelling', 'sentence_id', 'kind', 'detail'])
        w.writerows(rows)
    return {'file': str(out_path), 'rows': len(rows)}


def export_beta_coverage_csv(out_con, phase):
    rows = out_con.execute(
        "SELECT c.spelling, COUNT(DISTINCT c.id) candidates, "
        "COUNT(DISTINCT CASE WHEN se.id IS NOT NULL THEN se.candidate_id END) selected "
        "FROM example_candidates c LEFT JOIN selected_examples se "
        "ON se.candidate_id = c.id AND se.mmr_lambda=0.7 "
        "WHERE c.phase=? GROUP BY c.spelling ORDER BY selected DESC", (phase,)).fetchall()
    out_path = OUT / f'{phase}_coverage.csv'
    with open(out_path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'total_candidates', 'selected_examples'])
        w.writerows(rows)
    return {'file': str(out_path), 'rows': len(rows)}


def run(phase):
    con = unified_corpus.connect()
    out_con = schema.init_db(OUT / 'stage7.sqlite')
    report = {
        'examples': export_examples(con, out_con, phase),
        'collocations': export_collocations(out_con, phase),
        'chunks': export_chunks(out_con, phase),
        'sense_review_csv': export_sense_review_csv(out_con, phase),
        'ranking_comparison_csv': export_ranking_comparison_csv(out_con, phase),
        'collocation_review_csv': export_collocation_review_csv(out_con, phase),
        'boundary_cases_csv': export_boundary_cases_csv(out_con, phase),
        'coverage_csv': export_beta_coverage_csv(out_con, phase),
    }
    con.close()
    out_con.close()
    return report


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    args = parser.parse_args()
    print(json.dumps(run(args.phase), ensure_ascii=False, indent=2))
