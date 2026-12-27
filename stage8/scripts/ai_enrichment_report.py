"""Stage 8 section 10: separates what's fully auto-resolved from what genuinely needs AI/human
enrichment. No bulk AI content generation happens here -- this only enumerates and counts the
items for later, smaller-scale enrichment work.
"""
import hashlib
import json

import connect


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def run(con, out_con):
    rows = []

    nuance = out_con.execute(
        "SELECT source_headword_id, target_headword_id, relation_type FROM semantic_relations "
        "WHERE relation_type IN ('synonym','near_synonym')").fetchall()
    for a, b, rtype in nuance:
        rows.append(('유의어_뉘앙스_차이', 'semantic_relation', _id(a, b, rtype),
                      f'{a[:8]}<->{b[:8]} ({rtype}) 뉘앙스 차이 설명 필요', 'medium'))

    ambiguous = out_con.execute(
        "SELECT id, target_headword_id, candidate_headword_id FROM distractors WHERE status='ambiguous_answer'"
    ).fetchall()
    for did, t, c in ambiguous:
        rows.append(('사용상황별_의미차이', 'distractor', did,
                      f'{t[:8]}<->{c[:8]} 상황별 의미차이/복수정답 가능성 검토 필요', 'high'))
        rows.append(('복수정답_여부_판정', 'distractor', did,
                      f'{t[:8]}<->{c[:8]} ambiguous_answer 상태 - 복수정답 여부 사람 판정 필요', 'high'))

    dc = out_con.execute(
        "SELECT id, target_headword_id, candidate_headword_id FROM distractors WHERE status='distractor_candidate'"
    ).fetchall()
    for did, t, c in dc:
        rows.append(('자연스러운_오답_설명', 'distractor', did,
                      f'{t[:8]}<->{c[:8]} 오답 선택 시 자연스러운 설명 문구 필요 (자동 생성 안 함)', 'low'))

    adv_sense = con.execute(
        "SELECT headword_id FROM s7b.corrected_pool_assignment WHERE category_v2='기초단어의_심화의미'"
    ).fetchall()
    for (hid,) in adv_sense:
        rows.append(('일반의미_심화의미_학습가치_구분', 'headword', hid,
                      f'{hid[:8]} 기초의미/심화의미 학습가치 구분 필요', 'medium'))

    try:
        merge_candidates = con.execute(
            "SELECT headword_id, wordnet_sense_id, kaikki_sense_id FROM s6b.merge_candidate_pairs "
            "WHERE confirmed=0").fetchall()
    except Exception:
        merge_candidates = []
    for row in merge_candidates:
        rows.append(('사전간_충돌_불명확관계', 'merge_candidate', _id(*[str(x) for x in row]),
                      f'WordNet/Kaikki 의미 병합 후보(미확정) - {row}', 'medium'))

    db_rows = [(_id('ai', cat, ref), cat, rt, ref, desc, pri) for cat, rt, ref, desc, pri in rows]
    out_con.executemany('INSERT OR REPLACE INTO ai_enrichment_queue VALUES (?,?,?,?,?,?)', db_rows)
    out_con.commit()

    total_distractors = out_con.execute('SELECT COUNT(*) FROM distractors').fetchone()[0]
    rejected_or_related = out_con.execute(
        "SELECT COUNT(*) FROM distractors WHERE status IN ('rejected_distractor','related_word')").fetchone()[0]
    auto_resolved_ratio = round(rejected_or_related / total_distractors, 4) if total_distractors else None

    import collections
    by_cat = collections.Counter(r[0] for r in rows)
    return {'total_enrichment_items': len(db_rows), 'by_category': dict(by_cat),
            'auto_resolved_ratio_of_distractors': auto_resolved_ratio,
            'needs_enrichment_ratio_of_distractors': round(1 - auto_resolved_ratio, 4) if auto_resolved_ratio is not None else None}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
