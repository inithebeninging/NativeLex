"""Stage 8 section 8: structured candidate data for 10 future question types (A-J). Data only
-- no question engine or UI. Each record names its target, evidence sentence (when relevant),
and distractor set with their validation status so a future generator can decide what is safe to
show without re-deriving anything.
"""
import hashlib
import json

import connect

Q = connect.DIST_CFG['question_types']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _example_sentence(con, hid, phase):
    row = con.execute(
        "SELECT c.source_shard, c.sentence_id, c.token_index, c.char_start, c.char_end FROM "
        "s7.selected_examples se JOIN s7.example_candidates c ON c.id=se.candidate_id "
        "WHERE se.headword_id=? AND se.phase=? AND se.mmr_lambda=0.7 ORDER BY se.rank LIMIT 1",
        (hid, phase)).fetchone()
    if not row:
        return None
    shard, sid, tidx, cs, ce = row
    tbl = 's6.sentences' if shard == 's6' else 's6b.sentences'
    text = con.execute(f'SELECT original_text FROM {tbl} WHERE sentence_id=?', (sid,)).fetchone()
    return dict(source_shard=shard, sentence_id=sid, token_index=tidx, char_start=cs, char_end=ce,
                text=text[0] if text else None)


def gen_spelling(con, out_con, hid, spelling, phase):
    rows = out_con.execute(
        "SELECT candidate_headword_id, status FROM distractors WHERE target_headword_id=? AND source_kind='spelling' "
        "AND status != 'rejected_distractor' LIMIT 4", (hid,)).fetchall()
    if not rows:
        return None
    ex = _example_sentence(con, hid, phase)
    opts = [dict(headword_id=h, status=s) for h, s in rows]
    return dict(question_type='A', target_headword_id=hid, target_spelling=spelling, example=ex,
                options=opts, structure='빈칸에 들어갈 올바른 철자 선택 (A/B/C 등 활용형-구별 아님)')


def gen_pronunciation(con, out_con, hid, spelling, phase):
    rows = out_con.execute(
        "SELECT candidate_headword_id, status FROM distractors WHERE target_headword_id=? "
        "AND source_kind='pronunciation' AND status != 'rejected_distractor' LIMIT 4", (hid,)).fetchall()
    if not rows:
        return None
    return dict(question_type='B', target_headword_id=hid, target_spelling=spelling,
                options=[dict(headword_id=h, status=s) for h, s in rows],
                structure='듣고 올바른 철자/단어 선택 (발음 교정 기능 아님 - 듣기식별 문제 데이터만)')


def gen_synonym_distinction(con, out_con, hid, spelling, phase):
    rows = out_con.execute(
        "SELECT target_headword_id, source_sense_id, target_sense_id, relation_type, similarity_score "
        "FROM semantic_relations WHERE source_headword_id=? AND relation_type IN ('synonym','near_synonym') LIMIT 4",
        (hid,)).fetchall()
    if not rows:
        return None
    ex = _example_sentence(con, hid, phase)
    return dict(question_type='C', target_headword_id=hid, target_spelling=spelling, example=ex,
                options=[dict(headword_id=r[0], source_sense=r[1], target_sense=r[2], relation=r[3], sim=r[4])
                         for r in rows],
                structure='유의어 중 해당 문맥에 맞는 의미 구별 - 복수정답 가능성 있음(ambiguous_answer 상태 확인 필요)')


def gen_antonym(con, out_con, hid, spelling, phase):
    rows = out_con.execute(
        "SELECT target_headword_id, evidence FROM semantic_relations WHERE source_headword_id=? "
        "AND relation_type='antonym' LIMIT 4", (hid,)).fetchall()
    if not rows:
        return None
    return dict(question_type='D', target_headword_id=hid, target_spelling=spelling,
                options=[dict(headword_id=r[0], evidence=r[1]) for r in rows],
                structure='반의어 선택')


def gen_context_choice(con, out_con, hid, spelling, phase):
    ex = _example_sentence(con, hid, phase)
    if not ex:
        return None
    rows = out_con.execute(
        "SELECT candidate_headword_id, status, source_kind FROM distractors WHERE target_headword_id=? "
        "AND status='distractor_candidate' LIMIT 4", (hid,)).fetchall()
    if not rows:
        return None
    return dict(question_type='E', target_headword_id=hid, target_spelling=spelling, example=ex,
                options=[dict(headword_id=h, status=s, kind=k) for h, s, k in rows],
                structure='문맥상 빈칸에 가장 적절한 단어 선택')


def gen_collocation_choice(con, out_con, hid, spelling, phase):
    row = con.execute(
        "SELECT head_lemma, dependent_lemma, pattern_type FROM s7.collocations WHERE headword_id=? "
        "AND phase=? AND review_status='meets_threshold' ORDER BY logdice DESC LIMIT 1", (hid, phase)).fetchone()
    if not row:
        return None
    wrong_candidates = out_con.execute(
        "SELECT candidate_headword_id FROM distractors WHERE target_headword_id=? AND source_kind='semantic' "
        "AND status IN ('confusion_candidate','distractor_candidate') LIMIT 3", (hid,)).fetchall()
    return dict(question_type='F', target_headword_id=hid, target_spelling=spelling,
                correct_collocation=dict(head=row[0], dependent=row[1], pattern_type=row[2]),
                wrong_options=[w[0] for w in wrong_candidates],
                structure='올바른 콜로케이션(실제 logDice 상위) 선택, 오답은 관련/혼동 후보에서')


def gen_grammatical_pattern(con, out_con, hid, spelling, phase):
    rows = out_con.execute(
        "SELECT headword_id_b, feature, value_a, value_b FROM grammar_collocation_compare WHERE headword_id_a=?",
        (hid,)).fetchall()
    if not rows:
        return None
    return dict(question_type='G', target_headword_id=hid, target_spelling=spelling,
                comparisons=[dict(other=r[0], feature=r[1], value_target=r[2], value_other=r[3]) for r in rows],
                structure='문법적 결합 패턴(전치사/목적어 유형 등) 선택')


def gen_inflection_distinction(con, hid, spelling, phase):
    rows = con.execute(
        "SELECT headword_id FROM inflection_v2 WHERE base_headword_id=?", (hid,)).fetchall()
    if not rows:
        return None
    return dict(question_type='H', target_headword_id=hid, target_spelling=spelling,
                inflected_forms=[r[0] for r in rows], structure='활용형 구별 (원형 대 활용형 식별)')


def gen_definition_to_word(con, hid, spelling, phase):
    row = con.execute(
        "SELECT definition FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND match_method='exact_lemma' "
        "AND register_tags_suppressed=0 LIMIT 1", (hid,)).fetchone()
    if not row:
        return None
    return dict(question_type='I', target_headword_id=hid, target_spelling=spelling,
                definition_clue=row[0], structure='정의를 보고 해당 단어 찾기')


def gen_word_to_definition(con, out_con, hid, spelling, phase):
    row = con.execute(
        "SELECT definition FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND match_method='exact_lemma' "
        "AND register_tags_suppressed=0 LIMIT 1", (hid,)).fetchone()
    if not row:
        return None
    related_hids = [r[0] for r in out_con.execute(
        "SELECT target_headword_id FROM semantic_relations WHERE source_headword_id=? LIMIT 3", (hid,))]
    wrong_defs = []
    for rh in related_hids:
        d = con.execute(
            "SELECT definition FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND "
            "match_method='exact_lemma' AND register_tags_suppressed=0 LIMIT 1", (rh,)).fetchone()
        if d:
            wrong_defs.append(d)
    return dict(question_type='J', target_headword_id=hid, target_spelling=spelling,
                correct_definition=row[0], wrong_definitions=[w[0] for w in wrong_defs],
                structure='단어를 보고 올바른 영영 정의 찾기')


def run(con, out_con, hid_spelling_map, phase):
    generators = [
        ('A', gen_spelling), ('B', gen_pronunciation), ('C', gen_synonym_distinction),
        ('D', gen_antonym), ('E', gen_context_choice), ('F', gen_collocation_choice),
        ('G', gen_grammatical_pattern), ('H', None), ('I', None), ('J', None),
    ]
    rows = []
    for hid, spelling in hid_spelling_map.items():
        candidates = [
            ('A', gen_spelling(con, out_con, hid, spelling, phase)),
            ('B', gen_pronunciation(con, out_con, hid, spelling, phase)),
            ('C', gen_synonym_distinction(con, out_con, hid, spelling, phase)),
            ('D', gen_antonym(con, out_con, hid, spelling, phase)),
            ('E', gen_context_choice(con, out_con, hid, spelling, phase)),
            ('F', gen_collocation_choice(con, out_con, hid, spelling, phase)),
            ('G', gen_grammatical_pattern(con, out_con, hid, spelling, phase)),
            ('H', gen_inflection_distinction(con, hid, spelling, phase)),
            ('I', gen_definition_to_word(con, hid, spelling, phase)),
            ('J', gen_word_to_definition(con, out_con, hid, spelling, phase)),
        ]
        for qtype, data in candidates:
            if data is None:
                continue
            rows.append((_id('q', qtype, hid, phase), qtype, hid, None, None, None, None,
                          json.dumps([o for o in data.get('options', data.get('wrong_options', []))],
                                     ensure_ascii=False, default=str),
                          json.dumps(data, ensure_ascii=False, default=str), phase))

    out_con.executemany('INSERT OR IGNORE INTO question_candidates VALUES (?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    import collections
    by_type = collections.Counter(r[1] for r in rows)
    return {'total_question_candidates': len(rows), 'by_type': dict(by_type)}


if __name__ == '__main__':
    import argparse
    import schema
    from pathlib import Path
    import wordlist
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    hid_map = (wordlist.pilot50_spelling_to_hid(con) if args.phase == 'pilot_50'
               else wordlist.beta600_v2_spelling_to_hid(con))
    hid_spelling_map = {h: s for s, h in hid_map.items()}
    rep = run(con, out_con, hid_spelling_map, args.phase)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
