"""Stage 9 section 3/4: rule-based shared/relation explanations, generated entirely from
fields Stage7/7B/8 already computed and verified -- no AI call, no fabricated nuance. Also
reclassifies Stage8's 57,170 ai_enrichment_queue rows against these 8 editorial categories and
measures how many are now resolved without any human/AI edit.
"""
import hashlib
import json

import connect

CFG = connect.CFG


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def spelling_explanations(out_con_s8):
    rows = out_con_s8.execute(
        "SELECT id, headword_id_a, headword_id_b, spelling_a, spelling_b, levenshtein, "
        "normalized_distance, common_prefix_len, common_suffix_len, is_pure_inflection_pair "
        "FROM spelling_confusion").fetchall()
    out = []
    for rid, a, b, sa, sb, lev, norm, pre, suf, is_infl in rows:
        if is_infl:
            text = f"'{sa}'와 '{sb}'는 같은 단어의 활용형 관계입니다 (철자 차이가 아니라 굴절형)."
            etype = 'inflection_difference'
        else:
            text = (f"'{sa}'와 '{sb}'는 철자가 {lev}글자 다릅니다 (정규화 거리={norm:.2f}, "
                     f"공통 접두사 {pre}자, 공통 접미사 {suf}자). 철자를 혼동하지 않도록 주의하세요.")
            etype = 'spelling_difference'
        out.append((_id('expl', 'spelling', rid), 'shared', etype, a, b, None, 0, text,
                     f'spelling_confusion id={rid}'))
    return out


def pronunciation_explanations(out_con_s8):
    rows = out_con_s8.execute(
        "SELECT id, headword_id_a, headword_id_b, spelling_a, spelling_b, phoneme_edit_distance, "
        "relation, stress_pattern_a, stress_pattern_b FROM pronunciation_confusion").fetchall()
    out = []
    for rid, a, b, sa, sb, dist, relation, st_a, st_b in rows:
        if relation == 'identical':
            text = f"'{sa}'와 '{sb}'는 발음이 동일합니다(동음이의어). 철자로만 구분하세요."
        else:
            stress_note = '강세 위치가 다릅니다.' if st_a != st_b else '강세 위치는 같습니다.'
            text = f"'{sa}'와 '{sb}'는 발음이 비슷합니다(음소 편집거리={dist}). {stress_note}"
        out.append((_id('expl', 'pron', rid), 'shared', 'pronunciation_difference', a, b, None, 0, text,
                     f'pronunciation_confusion id={rid}'))
    return out


def pos_and_antonym_explanations(con, out_con_s8):
    out = []
    rows = out_con_s8.execute(
        "SELECT id, source_headword_id, target_headword_id, evidence FROM semantic_relations "
        "WHERE relation_type='antonym'").fetchall()
    for rid, a, b, ev in rows:
        out.append((_id('expl', 'antonym', rid), 'shared', 'antonym_relation', a, b, None, 0,
                     f'두 단어는 서로 반의어 관계입니다 ({ev}).', f'semantic_relations id={rid}'))

    pos_rows = out_con_s8.execute(
        "SELECT target_headword_id, candidate_headword_id, pos_match FROM distractors WHERE pos_match=0"
    ).fetchall()
    seen = set()
    for t, c, pm in pos_rows:
        key = tuple(sorted((t, c)))
        if key in seen:
            continue
        seen.add(key)
        out.append((_id('expl', 'pos', *key), 'shared', 'pos_difference', key[0], key[1], None, 0,
                     '두 단어는 주로 쓰이는 품사가 다릅니다.', 'distractors.pos_match=0 (word_occurrences 최빈 POS 비교)'))
    return out


def dictionary_definition_difference_explanations(con):
    """Rule-based: pull the two words' own dictionary definitions verbatim -- no AI paraphrase."""
    import wordlist  # noqa
    return []  # populated per-pair on demand inside card assembly; kept here only as a stub for symmetry


def grammar_pattern_explanations(con, out_con_s8):
    rows = out_con_s8.execute(
        "SELECT headword_id_a, headword_id_b, spelling_a, spelling_b, feature, value_a, value_b, basis "
        "FROM grammar_collocation_compare").fetchall()
    out = []
    for a, b, sa, sb, feat, va, vb, basis in rows:
        if va == vb:
            continue
        text = f"'{sa}'와 '{sb}'는 {feat} 특징이 다릅니다: {sa}={va}, {sb}={vb}."
        out.append((_id('expl', 'grammar', a, b, feat), 'shared', 'verified_grammar_pattern_difference',
                     a, b, None, 0, text, basis))
    return out


def run(con, out_con, out_con_s8):
    rows = (spelling_explanations(out_con_s8) + pronunciation_explanations(out_con_s8) +
            pos_and_antonym_explanations(con, out_con_s8) + grammar_pattern_explanations(con, out_con_s8))
    out_con.executemany('INSERT OR IGNORE INTO explanations VALUES (?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()

    import collections
    by_type = collections.Counter(r[2] for r in rows)
    return {'explanations_generated': len(rows), 'by_type': dict(by_type)}


def _phase_of(hid, pilot_hids, beta_hids):
    in_pilot, in_beta = hid in pilot_hids, hid in beta_hids
    if in_pilot and in_beta:
        return 'both'
    if in_pilot:
        return 'pilot_50'
    if in_beta:
        return 'beta_600'
    return 'expanded_core_pool'


def reclassify_editorial_queue(con, out_con, out_con_s8):
    """Re-derives Stage8's 57,170 items against the 8 Stage9 categories. Most 'natural wrong-
    answer explanation' items collapse into 기존사전정보로_해결가능/규칙기반_설명가능 because the
    rule-based explanation above now covers them without any AI/human edit."""
    expl_keys = {(r[3], r[4]) for r in out_con.execute(
        'SELECT id, kind, explanation_type, ref_headword_a, ref_headword_b FROM explanations')}
    expl_keys |= {(b, a) for a, b in expl_keys}

    queue = out_con_s8.execute('SELECT id, category, ref_type, ref_id, description FROM ai_enrichment_queue').fetchall()
    distractor_meta = {r[0]: (r[1], r[2]) for r in out_con_s8.execute(
        'SELECT id, target_headword_id, candidate_headword_id FROM distractors')}
    # ai_enrichment_report.py built '유의어_뉘앙스_차이' ref_id as _id(a, b, rtype) directly from the
    # (source, target, relation_type) triple -- not semantic_relations.id. Recompute the same hash
    # for the reversed pair to detect A->B / B->A duplicates without needing a stored mapping.
    nuance_pairs = {}
    for a, b, rtype in out_con_s8.execute(
            "SELECT source_headword_id, target_headword_id, relation_type FROM semantic_relations "
            "WHERE relation_type IN ('synonym','near_synonym')"):
        nuance_pairs[_id(a, b, rtype)] = (a, b, rtype)
        nuance_pairs.setdefault(_id(b, a, rtype), (b, a, rtype))

    import wordlist
    pilot_hids = set(wordlist.pilot50_spelling_to_hid(con).values())
    beta_hids = set(wordlist.beta600_v2_spelling_to_hid(con).values())

    rows = []
    seen_relation_pairs = set()
    for qid, category, ref_type, ref_id, desc in queue:
        headword_for_phase = None
        if category == '자연스러운_오답_설명':
            tgt_cand = distractor_meta.get(ref_id)
            headword_for_phase = tgt_cand[0] if tgt_cand else None
            if tgt_cand and tgt_cand in expl_keys:
                task_kind, status = '규칙기반_설명가능', 'resolved_by_rule'
            else:
                task_kind, status = '추가근거_필요', 'needs_editorial'
        elif category == '유의어_뉘앙스_차이':
            triple = nuance_pairs.get(ref_id)
            headword_for_phase = triple[0] if triple else None
            pair_key = tuple(sorted(triple[:2])) + (triple[2],) if triple else ref_id
            if pair_key in seen_relation_pairs:
                task_kind, status = '동일의미설명_중복', 'resolved_by_dedup'
            else:
                seen_relation_pairs.add(pair_key)
                task_kind, status = '실제뉘앙스_편집필요', 'needs_editorial'
        elif category == '사용상황별_의미차이':
            tgt_cand = distractor_meta.get(ref_id)
            headword_for_phase = tgt_cand[0] if tgt_cand else None
            task_kind, status = '복수정답_검수필요', 'needs_editorial'
        elif category == '복수정답_여부_판정':
            tgt_cand = distractor_meta.get(ref_id)
            headword_for_phase = tgt_cand[0] if tgt_cand else None
            task_kind, status = '복수정답_검수필요', 'needs_editorial'
        elif category == '사전간_충돌_불명확관계':
            task_kind, status = '추가근거_필요', 'needs_editorial'
        else:
            task_kind, status = '추가근거_필요', 'needs_editorial'

        phase = (_phase_of(headword_for_phase, pilot_hids, beta_hids) if headword_for_phase
                 else 'unknown_phase')
        rows.append((_id('et', qid), phase, task_kind, ref_type, ref_id, headword_for_phase, desc,
                      'rule_engine' if status == 'resolved_by_rule' else None, None, status))

    out_con.executemany('INSERT OR IGNORE INTO editorial_tasks VALUES (?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    import collections
    by_status = collections.Counter(r[9] for r in rows)
    by_kind = collections.Counter(r[2] for r in rows)
    by_phase_status = collections.Counter((r[1], r[9]) for r in rows)
    needs_editorial_by_phase = collections.Counter(r[1] for r in rows if r[9] == 'needs_editorial')
    return {'total_reclassified': len(rows), 'by_status': dict(by_status), 'by_task_kind': dict(by_kind),
            'needs_editorial_by_phase': dict(needs_editorial_by_phase),
            'by_phase_and_status': {f'{k[0]}::{k[1]}': v for k, v in by_phase_status.items()}}


if __name__ == '__main__':
    import sqlite3
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    out_con_s8 = sqlite3.connect(connect.STAGE8_DB)
    rep1 = run(con, out_con, out_con_s8)
    rep2 = reclassify_editorial_queue(con, out_con, out_con_s8)
    con.close()
    out_con.close()
    out_con_s8.close()
    print(json.dumps({'explanations': rep1, 'editorial_reclassification': rep2}, ensure_ascii=False, indent=2))
