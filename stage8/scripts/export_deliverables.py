import csv
import json
from pathlib import Path

import connect

OUT = connect.ROOT8 / 'output'


def _spelling_map(con):
    return dict(con.execute('SELECT id, spelling FROM s5b.stage4_headwords'))


def export_pilot50_semantic_relations(con, out_con, spelling):
    import wordlist
    hid_map = wordlist.pilot50_spelling_to_hid(con)
    hids = set(hid_map.values())
    rows = out_con.execute("SELECT * FROM semantic_relations").fetchall()
    cols = [d[1] for d in out_con.execute('PRAGMA table_info(semantic_relations)')]
    path = OUT / 'pilot_50_semantic_relations.jsonl'
    n = 0
    with open(path, 'w', encoding='utf-8') as f:
        for r in rows:
            d = dict(zip(cols, r))
            if d['source_headword_id'] not in hids and d['target_headword_id'] not in hids:
                continue
            d['source_spelling'] = spelling.get(d['source_headword_id'])
            d['target_spelling'] = spelling.get(d['target_headword_id'])
            f.write(json.dumps(d, ensure_ascii=False, default=str) + '\n')
            n += 1
    return n


def export_pilot50_confusable_words(con, out_con, spelling):
    import wordlist
    hid_map = wordlist.pilot50_spelling_to_hid(con)
    hids = set(hid_map.values())
    path = OUT / 'pilot_50_confusable_words.jsonl'
    n = 0
    with open(path, 'w', encoding='utf-8') as f:
        for tbl, kind in (('spelling_confusion', 'spelling'), ('pronunciation_confusion', 'pronunciation')):
            rows = out_con.execute(f'SELECT * FROM {tbl}').fetchall()
            cols = [d[1] for d in out_con.execute(f'PRAGMA table_info({tbl})')]
            for r in rows:
                d = dict(zip(cols, r))
                if d['headword_id_a'] not in hids and d['headword_id_b'] not in hids:
                    continue
                d['kind'] = kind
                f.write(json.dumps(d, ensure_ascii=False, default=str) + '\n')
                n += 1
    return n


def export_pilot50_distractor_candidates(con, out_con, spelling):
    import wordlist
    hid_map = wordlist.pilot50_spelling_to_hid(con)
    hids = set(hid_map.values())
    rows = out_con.execute('SELECT * FROM distractors').fetchall()
    cols = [d[1] for d in out_con.execute('PRAGMA table_info(distractors)')]
    path = OUT / 'pilot_50_distractor_candidates.jsonl'
    n = 0
    with open(path, 'w', encoding='utf-8') as f:
        for r in rows:
            d = dict(zip(cols, r))
            if d['target_headword_id'] not in hids:
                continue
            d['target_spelling'] = spelling.get(d['target_headword_id'])
            d['candidate_spelling'] = spelling.get(d['candidate_headword_id'])
            f.write(json.dumps(d, ensure_ascii=False, default=str) + '\n')
            n += 1
    return n


def export_beta600_relation_coverage(con, out_con, spelling):
    import wordlist
    hid_map = wordlist.beta600_v2_spelling_to_hid(con)
    rows = []
    for sp, hid in hid_map.items():
        n_rel = out_con.execute('SELECT COUNT(*) FROM semantic_relations WHERE source_headword_id=?',
                                  (hid,)).fetchone()[0]
        n_spell = out_con.execute('SELECT COUNT(*) FROM spelling_confusion WHERE headword_id_a=? OR headword_id_b=?',
                                    (hid, hid)).fetchone()[0]
        n_pron = out_con.execute('SELECT COUNT(*) FROM pronunciation_confusion WHERE headword_id_a=? OR headword_id_b=?',
                                   (hid, hid)).fetchone()[0]
        n_distr = out_con.execute('SELECT COUNT(*) FROM distractors WHERE target_headword_id=?', (hid,)).fetchone()[0]
        n_q = out_con.execute('SELECT COUNT(*) FROM question_candidates WHERE target_headword_id=?', (hid,)).fetchone()[0]
        rows.append((sp, n_rel, n_spell, n_pron, n_distr, n_q))
    path = OUT / 'beta_600_relation_coverage.csv'
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling', 'semantic_relations', 'spelling_confusion', 'pronunciation_confusion',
                     'distractors', 'question_candidates'])
        w.writerows(rows)
    return len(rows)


def export_review_csvs(out_con, spelling):
    path = OUT / 'spelling_confusion_review.csv'
    rows = out_con.execute(
        'SELECT headword_id_a, headword_id_b, spelling_a, spelling_b, levenshtein, damerau_levenshtein, '
        'normalized_distance, is_pure_inflection_pair, status FROM spelling_confusion ORDER BY normalized_distance'
    ).fetchall()
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling_a', 'spelling_b', 'levenshtein', 'damerau_levenshtein', 'normalized_distance',
                     'is_pure_inflection_pair', 'status'])
        for r in rows:
            w.writerow([r[2], r[3], r[4], r[5], round(r[6], 3), r[7], r[8]])
    n1 = len(rows)

    path2 = OUT / 'pronunciation_confusion_review.csv'
    rows2 = out_con.execute(
        'SELECT spelling_a, spelling_b, phonemes_a, phonemes_b, phoneme_edit_distance, relation '
        'FROM pronunciation_confusion ORDER BY phoneme_edit_distance').fetchall()
    with open(path2, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling_a', 'spelling_b', 'phonemes_a', 'phonemes_b', 'phoneme_edit_distance', 'relation'])
        w.writerows(rows2)
    n2 = len(rows2)

    path3 = OUT / 'semantic_contrast_review.csv'
    rows3 = out_con.execute(
        "SELECT source_headword_id, target_headword_id, relation_type, similarity_score, provenance, "
        "confidence, evidence FROM semantic_relations WHERE relation_type IN "
        "('antonym','grammatical_contrast','collocation_contrast','near_synonym')").fetchall()
    with open(path3, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['source_spelling', 'target_spelling', 'relation_type', 'similarity_score', 'provenance',
                     'confidence', 'evidence'])
        for r in rows3:
            w.writerow([spelling.get(r[0]), spelling.get(r[1])] + list(r[2:]))
    n3 = len(rows3)

    path4 = OUT / 'ambiguous_question_review.csv'
    rows4 = out_con.execute(
        "SELECT target_headword_id, candidate_headword_id, source_kind, multiple_answer_risk, basis "
        "FROM distractors WHERE status='ambiguous_answer'").fetchall()
    with open(path4, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['target_spelling', 'candidate_spelling', 'source_kind', 'multiple_answer_risk', 'basis'])
        for r in rows4:
            w.writerow([spelling.get(r[0]), spelling.get(r[1])] + list(r[2:]))
    n4 = len(rows4)

    return n1, n2, n3, n4


def export_ai_enrichment(out_con):
    rows = out_con.execute('SELECT * FROM ai_enrichment_queue').fetchall()
    cols = [d[1] for d in out_con.execute('PRAGMA table_info(ai_enrichment_queue)')]
    path = OUT / 'ai_enrichment_required.jsonl'
    with open(path, 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(dict(zip(cols, r)), ensure_ascii=False) + '\n')
    return len(rows)


def run():
    import sqlite3
    con = connect.connect()
    out_con = sqlite3.connect(OUT / 'stage8.sqlite')
    spelling = _spelling_map(con)
    n_rel = export_pilot50_semantic_relations(con, out_con, spelling)
    n_conf = export_pilot50_confusable_words(con, out_con, spelling)
    n_distr = export_pilot50_distractor_candidates(con, out_con, spelling)
    n_cov = export_beta600_relation_coverage(con, out_con, spelling)
    n1, n2, n3, n4 = export_review_csvs(out_con, spelling)
    n_ai = export_ai_enrichment(out_con)
    con.close()
    out_con.close()
    return {'pilot_50_semantic_relations': n_rel, 'pilot_50_confusable_words': n_conf,
            'pilot_50_distractor_candidates': n_distr, 'beta_600_relation_coverage': n_cov,
            'spelling_confusion_review': n1, 'pronunciation_confusion_review': n2,
            'semantic_contrast_review': n3, 'ambiguous_question_review': n4,
            'ai_enrichment_required': n_ai}


if __name__ == '__main__':
    print(json.dumps(run(), ensure_ascii=False, indent=2))
