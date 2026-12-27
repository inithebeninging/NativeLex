"""Stage 7 section 3: 7-factor weighted quality score. Every factor records its basis and,
when the underlying signal doesn't exist for a given shard/sentence, marks the field
'estimated'/'unmeasured' instead of fabricating a number (CLAUDE.md 금지: 측정하지 않은 값을 실측처럼
제시하지 않는다 원칙과 Stage7 스펙의 명시적 요구)."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CFG = json.loads((ROOT / 'stage7' / 'config' / 'example_ranking.json').read_text())
W = CFG['quality_score_weights']


def load_archaic_headword_set(con):
    return {r[0] for r in con.execute(
        "SELECT headword_id FROM s5b.precise_filter_decision "
        "WHERE decision_detail = '사실상_사용되지_않는_고어_폐어'")}


def _sentence_meta(con, shard, sentence_id):
    if shard == 's6':
        row = con.execute(
            "SELECT s.token_count, q.token_count_category, q.proper_noun_ratio, "
            "q.has_predicate, q.ends_with_terminal_punct, d.publication_date "
            "FROM sentences s JOIN quality_assessment q ON q.sentence_id = s.sentence_id "
            "JOIN documents d ON d.document_id = s.document_id "
            "WHERE s.sentence_id = ?", (sentence_id,)).fetchone()
        token_count, tcc, propn_ratio, has_pred, ends_term, pub_date = row
        self_contained, pronoun_ratio = None, None
    else:
        row = con.execute(
            "SELECT s.token_count, q.token_count_category, q.proper_noun_ratio, "
            "q.has_predicate, q.ends_with_terminal_punct, d.publication_date, "
            "q.self_contained, q.pronoun_without_local_antecedent_ratio "
            "FROM s6b.sentences s JOIN s6b.quality_assessment q ON q.sentence_id = s.sentence_id "
            "JOIN s6b.documents d ON d.document_id = s.document_id "
            "WHERE s.sentence_id = ?", (sentence_id,)).fetchone()
        (token_count, tcc, propn_ratio, has_pred, ends_term, pub_date, self_contained,
         pronoun_ratio) = row
    return dict(token_count=token_count, token_count_category=tcc, proper_noun_ratio=propn_ratio,
                has_predicate=has_pred, ends_with_terminal_punct=ends_term,
                publication_date=pub_date, self_contained=self_contained,
                pronoun_ratio=pronoun_ratio)


def _collocation_hits(con, shard, sentence_id, token_index):
    tbl = 'dependency_pattern_occurrences' if shard == 's6' else 's6b.dependency_pattern_occurrences'
    row = con.execute(
        f"SELECT COUNT(*) FROM {tbl} WHERE sentence_id = ? AND "
        f"(head_token_index = ? OR dependent_token_index = ?)",
        (sentence_id, token_index, token_index)).fetchone()
    return row[0]


def score_candidate(con, archaic_hids, cand):
    (cid, headword_id, spelling, phase, shard, sentence_id, token_index, surface, lemma, pos,
     method, confidence, review_status, cand_sense_json, cstart, cend, acq_mode, source_id,
     dist_status) = cand

    estimated = []
    basis = {}

    meta = _sentence_meta(con, shard, sentence_id)

    # 1. target_word_clarity (25) -- measured: confidence/matching_method/review_status
    clarity = 1.0
    if method.startswith('casefold'):
        clarity *= (1 - CFG['target_word_clarity']['low_confidence_match_penalty'])
    if review_status == 'review_required_bridged':
        clarity *= (1 - CFG['target_word_clarity']['review_required_bridged_penalty'])
    elif review_status == 'review_required_pos_conflict':
        clarity *= (1 - CFG['target_word_clarity']['pos_conflict_unbridged_penalty'])
    basis['target_word_clarity'] = f'method={method}, review_status={review_status}'
    target_word_clarity = clarity * W['target_word_clarity']

    # 2. sentence_completeness (20) -- has_predicate measured both shards; self_contained/pronoun
    #    only exist in stage6b schema -> estimated(neutral 0.5) for stage6 rows.
    comp = 1.0 if meta['has_predicate'] else 0.3
    if meta['ends_with_terminal_punct']:
        comp = min(1.0, comp + CFG['sentence_completeness']['ends_with_terminal_punct_bonus'])
    else:
        # Pilot 50에서 발견: 종결부호 없이 중간에 잘린 문장(예: 'ephemeral' 1번 예문, 콜론 뒤에서 잘린
        # 장문)이 has_predicate=1이라는 이유만으로 74점대 고득점을 받는 문제 발견 -> 명시적 감점 추가
        comp *= (1 - CFG['sentence_completeness'].get('no_terminal_punct_penalty', 0.35))
    if meta['self_contained'] is not None:
        if meta['self_contained']:
            comp = min(1.0, comp + CFG['sentence_completeness']['self_contained_bonus'])
        if meta['pronoun_ratio']:
            comp = max(0.0, comp - meta['pronoun_ratio'] *
                       CFG['sentence_completeness']['pronoun_without_antecedent_penalty_per_unit'])
    else:
        estimated.append('sentence_completeness.self_contained_unmeasured_stage6')
        comp = comp  # neutral: no self_contained bonus/penalty applied for stage6 rows
    basis['sentence_completeness'] = (
        f"has_predicate={meta['has_predicate']}, ends_term={meta['ends_with_terminal_punct']}, "
        f"self_contained={meta['self_contained']}")
    sentence_completeness = comp * W['sentence_completeness']

    # 3. difficulty_appropriateness (15) -- structural signal only, lexical CEFR-level not in corpus
    lo, hi = CFG['difficulty_appropriateness']['preferred_token_range']
    alo, ahi = CFG['difficulty_appropriateness']['acceptable_token_range']
    tc = meta['token_count'] or 0
    if lo <= tc <= hi:
        diff = 1.0
    elif alo <= tc <= ahi:
        diff = 0.6
    else:
        diff = 0.2
    cap = CFG['difficulty_appropriateness']['proper_noun_ratio_soft_cap']
    if (meta['proper_noun_ratio'] or 0) > cap:
        diff *= 0.7
    estimated.append('difficulty_appropriateness.lexical_level_unmeasured_structural_only')
    basis['difficulty_appropriateness'] = f"token_count={tc}, proper_noun_ratio={meta['proper_noun_ratio']}"
    difficulty_appropriateness = diff * W['difficulty_appropriateness']

    # 4. collocation_value (15) -- measured: actual dependency_pattern_occurrences hits
    hits = _collocation_hits(con, shard, sentence_id, token_index)
    min_full = CFG['collocation_value']['min_pattern_hits_for_full_score']
    colloc = min(1.0, hits / min_full) if min_full else (1.0 if hits else 0.0)
    basis['collocation_value'] = f'dependency_pattern_hits={hits}'
    collocation_value = colloc * W['collocation_value']

    # 5. context_independence (10) -- only measurable via stage6b's self_contained/pronoun cols
    if meta['self_contained'] is not None:
        ctx = 1.0 if meta['self_contained'] else 0.4
        ctx -= (meta['pronoun_ratio'] or 0) * 0.5
        ctx = max(0.0, min(1.0, ctx))
    else:
        ctx = 0.5
        estimated.append('context_independence.unmeasured_stage6_neutral_value')
    basis['context_independence'] = f"self_contained={meta['self_contained']}"
    context_independence = ctx * W['context_independence']

    # 6. modern_english_fit (10) -- measured only via archaic-headword set match + pub_date
    modern = 1.0
    if headword_id in archaic_hids:
        modern *= (1 - CFG['modern_english_fit']['archaic_headword_penalty'])
        basis_modern = 'headword in Stage5B all-senses-archaic set(485)'
    else:
        basis_modern = 'headword not in archaic set'
    try:
        year = int((meta['publication_date'] or '0000')[:4])
        if year and year < 1900:
            modern *= (1 - CFG['modern_english_fit']['gutenberg_pre_1900_soft_penalty'])
            basis_modern += f'; pub_year={year}<1900 soft penalty'
    except ValueError:
        pass
    estimated.append('modern_english_fit.word_level_modernity_estimated_via_archaic_set_only')
    basis['modern_english_fit'] = basis_modern
    modern_english_fit = modern * W['modern_english_fit']

    # 7. sentence_length (5) -- measured: token_count
    ideal = CFG['sentence_length']['ideal_token_count']
    falloff = CFG['sentence_length']['falloff_per_token']
    length_score = max(0.0, 1 - abs(tc - ideal) * falloff)
    basis['sentence_length'] = f'token_count={tc}, ideal={ideal}'
    sentence_length = length_score * W['sentence_length']

    total = (target_word_clarity + sentence_completeness + difficulty_appropriateness +
              collocation_value + context_independence + modern_english_fit + sentence_length)

    return dict(
        candidate_id=cid, target_word_clarity=target_word_clarity,
        sentence_completeness=sentence_completeness,
        difficulty_appropriateness=difficulty_appropriateness,
        collocation_value=collocation_value, context_independence=context_independence,
        modern_english_fit=modern_english_fit, sentence_length=sentence_length,
        total_score=total, estimated_fields_json=json.dumps(estimated, ensure_ascii=False),
        basis_json=json.dumps(basis, ensure_ascii=False))


def run(con, out_con, phase):
    archaic_hids = load_archaic_headword_set(con)
    cands = out_con.execute(
        'SELECT id, headword_id, spelling, phase, source_shard, sentence_id, token_index, '
        'original_surface, lemma, pos, matching_method, confidence, review_status, '
        'candidate_sense_ids_json, char_start, char_end, acquisition_mode, source_id, '
        'distribution_status FROM example_candidates WHERE phase = ?', (phase,)).fetchall()
    rows = []
    for cand in cands:
        s = score_candidate(con, archaic_hids, cand)
        rows.append((s['candidate_id'], s['target_word_clarity'], s['sentence_completeness'],
                      s['difficulty_appropriateness'], s['collocation_value'],
                      s['context_independence'], s['modern_english_fit'], s['sentence_length'],
                      s['total_score'], s['estimated_fields_json'], s['basis_json']))
    out_con.executemany(
        'INSERT OR REPLACE INTO example_scores VALUES (?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'phase': phase, 'scored': len(rows)}


if __name__ == '__main__':
    import argparse
    import sqlite3
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    args = parser.parse_args()
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    rep = run(con, out_con, args.phase)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
