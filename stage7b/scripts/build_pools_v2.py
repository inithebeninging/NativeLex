"""Stage 7B section 6: Core Learning Pool re-validation across all 101,715 headwords using the
corrected signals (independent-sense v2, proper-noun v2, base-form v2). Reuses Stage5B's own
noise/conflict/archaic/specialized/rare detections AS-IS (not shown to be buggy) and ONLY changes
the branches confirmed broken: the inflection independent-meaning check and the missing
proper-noun cross-check. Preserves headword/POS/sense granularity by keeping proper_noun_audit's
'고유명사와_일반어휘_공존' state rather than collapsing to a single verdict.
"""
import hashlib
import json
from datetime import datetime, timezone

import connect

CFG = connect.CFG
FUNCTION_BASES = set(CFG['function_word_base_lemmas'])
PURE_FUNCTION_LEMMAS = set(CFG['pure_function_word_lemmas'])
RULE_VERSION = 'stage7b-v1'


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def run(con, out_con):
    now = datetime.now(timezone.utc).isoformat()
    headwords = con.execute('SELECT id, spelling FROM s5b.stage4_headwords').fetchall()
    s5b_decision = dict(con.execute(
        "SELECT headword_id, decision || '::' || decision_detail FROM s5b.precise_filter_decision"))
    foundation = {r[0]: r for r in con.execute(
        'SELECT headword_id, is_foundation, coca_rank FROM foundation_basis')}
    advanced_by_hw, plain_by_hw = {}, {}
    for sense_ref, hid, is_adv in con.execute(
            'SELECT sense_ref, headword_id, is_advanced_signal FROM sense_basic_advanced'):
        (advanced_by_hw if is_adv else plain_by_hw).setdefault(hid, []).append(sense_ref)

    is_infl_v1 = dict(con.execute('SELECT headword_id, is_inflected_surface_form FROM inflection_v2'))
    has_ind_v2 = dict(out_con.execute('SELECT headword_id, has_independent_sense_v2 FROM corrected_independent_sense'))
    base_v2 = dict(out_con.execute('SELECT headword_id, base_spelling_v2 FROM corrected_base_form'))
    base_v1 = dict(con.execute('SELECT headword_id, base_spelling FROM inflection_v2'))
    noun_audit = {r[0]: r for r in out_con.execute(
        'SELECT headword_id, status, basis FROM proper_noun_audit')}
    primary_v1 = dict(con.execute('SELECT headword_id, pool FROM primary_pool'))

    rows = []
    changed_count = 0
    for hid, spelling in headwords:
        decision = s5b_decision.get(hid, '')
        prior_pool = primary_v1.get(hid)

        # 1. noise/typo, source-conflict, archaic, low-value-abbreviation: reuse Stage5B as-is
        if decision.startswith('exclude_candidate::명백한_오탈자'):
            category, basis, conf = '판정불확실', 'Stage5B 오탈자 판정 재사용 (버그 없음 확인)', 'rule_based'
        elif decision.startswith('review_required::출처간_충돌'):
            category, basis, conf = '판정불확실', 'Stage5B 출처간 충돌 판정 재사용', 'uncertain'
        elif decision.startswith('exclude_candidate::사실상_사용되지_않는_고어_폐어'):
            category, basis, conf = '고어', 'Stage5B 고어 판정 재사용', 'uncertain'
        elif decision.startswith('exclude_candidate::일반_학습_가치_없는_약어'):
            category, basis, conf = '희귀어', 'Stage5B 저빈도 약어 판정 재사용', 'uncertain'
        elif decision.startswith('separate_pool::극도로_전문적인_용어'):
            category, basis, conf = '전문어', 'Stage5B 전문분야 전용 판정 재사용', 'uncertain'
        elif decision.startswith('separate_pool::희귀하지만_유효한_단어'):
            category, basis, conf = '희귀어', 'Stage5B 희귀 판정 재사용', 'uncertain'
        else:
            # 2. proper-noun check (NEW, root_cause_2 fix) -- takes priority over inflection/foundation
            na = noun_audit.get(hid)
            if na and na[1] == '고유명사_단독':
                category, basis, conf = '고유명사', f'[Stage7B 신규] {na[2]}', 'rule_based'
            elif na and na[1] == '고유명사와_일반어휘_공존':
                category, basis, conf = '고유명사와_일반어휘_공존', f'[Stage7B 신규] {na[2]}', 'rule_based'
            elif spelling.casefold() in PURE_FUNCTION_LEMMAS:
                category, basis, conf = '기능어', '[Stage7B 신규] 순수 폐쇄부류 기능어 목록 명시적 매치 - 문법 학습 트랙으로 구분', 'rule_based'
            else:
                # 3. inflection check (CORRECTED, root_cause_1/1b fix)
                infl = is_infl_v1.get(hid, 0)
                ind = has_ind_v2.get(hid, 0)
                base_spelling = base_v2.get(hid) or base_v1.get(hid)
                if infl and not ind:
                    category = '독립_의미_없는_활용형'
                    basis = f'[Stage7B 수정] 활용형이며 독립의미 없음(v2 재계산). 원형={base_spelling}'
                    conf = 'rule_based'
                elif infl and ind and base_spelling in FUNCTION_BASES:
                    category = '독립_의미_있는_활용형'
                    basis = (f'[Stage7B 신규] be/have/do/조동사/관사 계열({base_spelling})의 단순 활용형이나 '
                              f'사전상 독립 의미도 존재 - 일반 중상급 학습풀로 승격하지 않고 활용형/심화의미 학습 대상으로 보존')
                    conf = 'rule_based'
                else:
                    found = foundation.get(hid)
                    is_found = bool(found[1]) if found else False
                    adv_senses = advanced_by_hw.get(hid, [])
                    plain_senses = plain_by_hw.get(hid, [])
                    if is_found:
                        if plain_senses:
                            category, basis, conf = '기초_어휘', f'COCA/NGSL 기초 어휘, 기본의미 {len(plain_senses)}개', 'rule_based'
                        elif adv_senses:
                            category, basis, conf = '기초단어의_심화의미', '기초어휘 빈도이나 직접의미가 전부 전문분야', 'uncertain'
                        else:
                            category, basis, conf = '판정불확실', 'COCA/NGSL 기초어휘 빈도는 충족하나 사전의미 없음', 'uncertain'
                    elif decision.startswith('preserve') or decision.startswith('separate_pool::실용적인_약어'):
                        if plain_senses or not adv_senses:
                            category, basis, conf = '현대_일반_영어_학습_후보', f'[Stage7B] 비기초 어휘, 직접 일반의미 확인(v2)', 'rule_based'
                        else:
                            category, basis, conf = '상급_일반_어휘', f'[Stage7B] 비기초 어휘, 전문의미 위주', 'uncertain'
                    else:
                        category, basis, conf = '판정불확실', '근거 부족 (재분류 대상 아님)', 'uncertain'

        is_changed = int(prior_pool is not None and
                          ((prior_pool == 'Core Learning Pool') != (category in
                            ('현대_일반_영어_학습_후보', '상급_일반_어휘', '기초단어의_심화의미'))))
        if is_changed:
            changed_count += 1
        rows.append((hid, spelling, category, prior_pool,
                      is_changed, basis, conf, RULE_VERSION, now))

    out_con.executemany(
        'INSERT OR REPLACE INTO corrected_pool_assignment VALUES (?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()

    import collections
    cat_counts = collections.Counter(r[2] for r in rows)
    return {'total_headwords': len(rows), 'category_v2_distribution': dict(cat_counts),
            'changed_core_pool_membership': changed_count}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
