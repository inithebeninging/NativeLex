"""Stage 8 section 7: unifies semantic/spelling/pronunciation/grammar candidates into the
6-state distractor lifecycle. 'validated_distractor' is NEVER auto-assigned by this script --
the spec requires independent human review before that state, so the automated ceiling is
'distractor_candidate' (or 'ambiguous_answer'/'rejected_distractor' when evidence is clear
enough to downgrade). A human (or a later review pass) promotes distractor_candidate ->
validated_distractor explicitly.
"""
import hashlib
import json

import connect

CFG = connect.DIST_CFG


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _primary_pos(con, hid):
    rows = con.execute(
        "SELECT pos, COUNT(*) c FROM (SELECT pos FROM s6.word_occurrences WHERE headword_id=? "
        "UNION ALL SELECT pos FROM s6b.word_occurrences WHERE headword_id=?) GROUP BY pos ORDER BY c DESC LIMIT 1",
        (hid, hid)).fetchone()
    return rows[0] if rows else None


def from_semantic_relations(con, out_con):
    rows = out_con.execute(
        "SELECT id, source_headword_id, target_headword_id, source_sense_id, target_sense_id, "
        "relation_type, similarity_score, provenance, confidence FROM semantic_relations").fetchall()
    out = []
    pos_cache = {}
    for rid, src, tgt, s_sid, t_sid, rtype, sim, prov, conf in rows:
        if src not in pos_cache:
            pos_cache[src] = _primary_pos(con, src)
        if tgt not in pos_cache:
            pos_cache[tgt] = _primary_pos(con, tgt)
        pos_match = int(pos_cache[src] == pos_cache[tgt]) if pos_cache[src] and pos_cache[tgt] else None

        if rtype == 'hypernym' or rtype == 'hyponym' or rtype == 'semantically_related':
            status = 'related_word'
        elif rtype in ('synonym', 'near_synonym') and pos_match:
            status = 'ambiguous_answer' if (rtype == 'synonym' or (sim and sim >= 0.85)) else 'distractor_candidate'
        elif rtype == 'antonym' and pos_match:
            status = 'distractor_candidate'
        elif rtype == 'contextually_similar':
            status = 'confusion_candidate'
        else:
            status = 'related_word'

        basis = f'relation_type={rtype}, provenance={prov}, confidence={conf}, similarity={sim}'
        out.append((tgt, t_sid, src, s_sid, rid, 'semantic', pos_match, None, None, None, None,
                     status, basis))
    return out


def from_spelling_confusion(con, out_con):
    rows = out_con.execute(
        "SELECT id, headword_id_a, headword_id_b, is_pure_inflection_pair, status, normalized_distance "
        "FROM spelling_confusion").fetchall()
    out = []
    pos_cache = {}
    for rid, a, b, is_infl, sp_status, norm_dist in rows:
        if a not in pos_cache:
            pos_cache[a] = _primary_pos(con, a)
        if b not in pos_cache:
            pos_cache[b] = _primary_pos(con, b)
        pos_match = int(pos_cache[a] == pos_cache[b]) if pos_cache[a] and pos_cache[b] else None
        if is_infl:
            status = 'confusion_candidate'
        elif pos_match:
            status = 'distractor_candidate'
        else:
            status = 'confusion_candidate'
        basis = f'spelling 정규화거리={norm_dist:.3f}, pure_inflection={bool(is_infl)}'
        out.append((a, None, b, None, rid, 'spelling', pos_match, int(not is_infl), None, None, None,
                     status, basis))
        out.append((b, None, a, None, rid, 'spelling', pos_match, int(not is_infl), None, None, None,
                     status, basis))
    return out


def from_pronunciation_confusion(con, out_con):
    rows = out_con.execute(
        "SELECT id, headword_id_a, headword_id_b, relation, phoneme_edit_distance FROM pronunciation_confusion"
    ).fetchall()
    out = []
    pos_cache = {}
    for rid, a, b, relation, dist in rows:
        if a not in pos_cache:
            pos_cache[a] = _primary_pos(con, a)
        if b not in pos_cache:
            pos_cache[b] = _primary_pos(con, b)
        pos_match = int(pos_cache[a] == pos_cache[b]) if pos_cache[a] and pos_cache[b] else None
        status = 'distractor_candidate' if relation == 'identical' else 'confusion_candidate'
        basis = f'발음 관계={relation}, 음소편집거리={dist}'
        out.append((a, None, b, None, rid, 'pronunciation', pos_match, None, None, None, None, status, basis))
        out.append((b, None, a, None, rid, 'pronunciation', pos_match, None, None, None, None, status, basis))
    return out


def apply_grammar_check(con, out_con, rows):
    """Downgrades to 'rejected_distractor' when POS clearly mismatches; flags grammar-based
    fitness text for the rest. Never auto-promotes to validated_distractor."""
    grammar_pairs = {}
    for a, b, feat, va, vb in out_con.execute(
            'SELECT headword_id_a, headword_id_b, feature, value_a, value_b FROM grammar_collocation_compare'):
        grammar_pairs.setdefault((a, b), {})[feat] = (va, vb)

    out = []
    for (target, t_sid, cand, c_sid, src_rel, kind, pos_match, infl_match, g_fit, s_fit, c_fit, status, basis) in rows:
        if pos_match == 0:
            status = 'rejected_distractor'
            basis += ' | POS 불일치로 자동 거부'
        g_fit = '문법비교자료있음' if (target, cand) in grammar_pairs or (cand, target) in grammar_pairs else '미비교'
        s_fit = 'review_required' if status not in ('rejected_distractor',) else 'n/a'
        c_fit = 'review_required' if status not in ('rejected_distractor',) else 'n/a'
        multi_risk = 'high' if status == 'ambiguous_answer' else ('n/a' if status == 'rejected_distractor' else 'uncertain')
        out.append((target, t_sid, cand, c_sid, src_rel, kind, pos_match, infl_match, g_fit, s_fit, c_fit,
                     multi_risk, status, basis))
    return out


def run(con, out_con):
    rows = (from_semantic_relations(con, out_con) + from_spelling_confusion(con, out_con) +
            from_pronunciation_confusion(con, out_con))
    finalized = apply_grammar_check(con, out_con, rows)
    db_rows = []
    for (target, t_sid, cand, c_sid, src_rel, kind, pos_match, infl_match, g_fit, s_fit, c_fit, multi_risk,
         status, basis) in finalized:
        db_rows.append((_id('distr', target, cand, src_rel, kind), target, t_sid, cand, c_sid, src_rel, kind,
                         pos_match, infl_match, g_fit, s_fit, c_fit, multi_risk, status, basis))
    out_con.executemany(
        'INSERT OR IGNORE INTO distractors VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()

    import collections
    status_counts = collections.Counter(r[13] for r in db_rows)
    return {'total_distractor_rows': len(db_rows), 'by_status': dict(status_counts),
            'note': "validated_distractor는 이 스크립트가 자동으로 부여하지 않음 -- 독립 검수 후 수동 승격 필요"}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
