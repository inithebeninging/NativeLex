"""Stage 7B section 7: corrected learning-priority score. NOT a raw-frequency ranking --
targeted_acquisition sentences and Tatoeba placeholder-name occurrences are excluded from the
frequency signal (same population-separation principle as Stage7's PMI/logDice), and
classic-literature-only words get a separate modern-usage check rather than being penalized just
for appearing in Gutenberg. All weights/factors live in config, not hardcoded inline.
"""
import json
import math

import connect

CFG = connect.CFG['priority_score_v2_weights']
PLACEHOLDER_NAMES = set(connect.CFG['proper_noun_rule_v2']['tatoeba_placeholder_names'])


def run(con, out_con):
    archaic_hids = {r[0] for r in con.execute(
        "SELECT headword_id FROM s5b.precise_filter_decision "
        "WHERE decision_detail = '사실상_사용되지_않는_고어_폐어'")}

    master = out_con.execute('SELECT headword_id, spelling, category_v2 FROM master_pool WHERE included=1').fetchall()
    spelling_by_hid = {h: s for h, s, _ in master}

    ind_sense = {r[0]: (r[1], r[2], r[3]) for r in out_con.execute(
        'SELECT headword_id, wn_exact_lemma_count, kaikki_real_sense_count_v2, '
        'wn_exact_form_count_excluded FROM corrected_independent_sense')}

    # general-population occurrence counts (exclude targeted_acquisition, exclude placeholder names)
    gen_occ, doc_sets, pos_sets, register_sets, colloc_counts = {}, {}, {}, {}, {}
    for shard, woc, sent, doc in (
            ('s6', 's6.word_occurrences', 's6.sentences', 's6.documents'),
            ('s6b', 's6b.word_occurrences', 's6b.sentences', 's6b.documents')):
        acq_col = "s.acquisition_mode" if shard == 's6b' else "'general_sample'"
        rows = con.execute(f"""
            SELECT w.headword_id, w.pos, d.document_id, d.register, {acq_col}
            FROM {woc} w JOIN {sent} s ON s.sentence_id=w.sentence_id
            JOIN {doc} d ON d.document_id=s.document_id
        """).fetchall()
        for hid, pos, doc_id, register, acq in rows:
            spelling = spelling_by_hid.get(hid)
            if spelling in PLACEHOLDER_NAMES:
                continue
            if acq == 'targeted_acquisition':
                continue
            gen_occ[hid] = gen_occ.get(hid, 0) + 1
            doc_sets.setdefault(hid, set()).add(doc_id)
            pos_sets.setdefault(hid, set()).add(pos)
            register_sets.setdefault(hid, set()).add(register)

    for shard, dpo in (('s6', 's6.dependency_pattern_occurrences'), ('s6b', 's6b.dependency_pattern_occurrences')):
        for hid, cnt in con.execute(
                f'SELECT head_headword_id, COUNT(*) FROM {dpo} WHERE head_headword_id IS NOT NULL GROUP BY head_headword_id'):
            colloc_counts[hid] = colloc_counts.get(hid, 0) + cnt
        for hid, cnt in con.execute(
                f'SELECT dependent_headword_id, COUNT(*) FROM {dpo} WHERE dependent_headword_id IS NOT NULL GROUP BY dependent_headword_id'):
            colloc_counts[hid] = colloc_counts.get(hid, 0) + cnt

    max_gen_occ = max(gen_occ.values()) if gen_occ else 1
    max_colloc = max(colloc_counts.values()) if colloc_counts else 1

    specialized_hids = {r[0] for r in con.execute(
        "SELECT headword_id FROM s5b.precise_filter_decision WHERE decision_detail='극도로_전문적인_용어'")}

    rows = []
    for hid, spelling, cat in master:
        wn_c, kk_c, wn_excl = ind_sense.get(hid, (0, 0, 0))
        total_sense = wn_c + kk_c
        clarity = CFG['dictionary_sense_clarity'] * min(1.0, total_sense / 3) if total_sense else 0.0

        modern = CFG['modern_usage_evidence'] * (0.0 if hid in archaic_hids else 1.0)

        freq = math.log1p(gen_occ.get(hid, 0)) / math.log1p(max_gen_occ) if max_gen_occ else 0
        freq_score = CFG['general_vocabulary_frequency'] * freq

        doc_div = min(1.0, len(doc_sets.get(hid, set())) / 5)
        doc_score = CFG['source_document_diversity'] * doc_div

        reg_div = (min(1.0, len(pos_sets.get(hid, set())) / 2) * 0.5 +
                   min(1.0, len(register_sets.get(hid, set())) / 2) * 0.5)
        reg_score = CFG['grammatical_register_diversity'] * reg_div

        colloc = math.log1p(colloc_counts.get(hid, 0)) / math.log1p(max_colloc) if max_colloc else 0
        colloc_score = CFG['collocation_richness'] * colloc

        example_score = CFG['example_quality_available'] * (1.0 if gen_occ.get(hid, 0) > 0 else 0.0)

        level_score = CFG['level_appropriateness'] * (1.0 if 1 <= total_sense <= 15 else 0.5)

        penalty = CFG['specialized_domain_penalty'] if hid in specialized_hids else 0.0

        total = (clarity + modern + freq_score + doc_score + reg_score + colloc_score +
                 example_score + level_score - penalty)
        basis = {'wn_exact_lemma': wn_c, 'kaikki_real': kk_c, 'gen_occurrences': gen_occ.get(hid, 0),
                 'distinct_documents': len(doc_sets.get(hid, set())), 'is_archaic': hid in archaic_hids,
                 'is_specialized': hid in specialized_hids}
        rows.append((hid, clarity, modern, freq_score, doc_score, reg_score, colloc_score,
                      example_score, penalty, level_score, total, json.dumps(basis, ensure_ascii=False)))

    out_con.executemany(
        'INSERT OR REPLACE INTO priority_score_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'scored_headwords': len(rows), 'max_score': max((r[10] for r in rows), default=0),
            'avg_score': round(sum(r[10] for r in rows) / len(rows), 2) if rows else 0}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
