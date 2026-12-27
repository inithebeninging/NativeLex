"""Stage 5C step 2: the nine learning pools. Reuses Stage 5B's already-correct checks (noise
string pattern, proper-noun-without-general-sense, archaic-only, specialized-only, rare-only,
source conflicts) via its tags_v2/precise_filter_decision tables, and replaces ONLY the two
parts confirmed buggy in step 1: the foundation/basic-vs-advanced split (Stage 5B had none --
it let any dictionary match drive a 'intermediate-advanced' label regardless of how basic the
word actually is) and the inflection independent-meaning check (fixed 'cats'/'walked').

A headword can sit in more than one pool (e.g. a foundation word with one plain sense and one
specialized sense is in Foundation Pool AND has an Advanced Sense Pool entry) -- pool_membership
is a junction table, not a single column. A separate `primary_pool` view resolves exactly one
pool per headword for simple CSV export, using the precedence documented inline below.
"""
import json
from datetime import datetime, timezone

RULE_VERSION = 'stage5c-v1'
POOLS = ['Valid Vocabulary Pool', 'Core Learning Pool', 'Advanced Sense Pool', 'Foundation Pool',
         'Specialized Pool', 'Rare Pool', 'Excluded Pool', 'Unresolved Pool', 'Expression Pool']

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS pool_membership (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL,
  pool TEXT NOT NULL CHECK (pool IN ({', '.join(repr(p) for p in POOLS)})),
  granularity TEXT NOT NULL CHECK (granularity IN ('headword', 'sense')), sense_ref TEXT,
  basis TEXT NOT NULL, confidence TEXT NOT NULL CHECK (confidence IN ('rule_based', 'uncertain')),
  rule_version TEXT NOT NULL, assigned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pool_membership_headword ON pool_membership(headword_id);
CREATE INDEX IF NOT EXISTS idx_pool_membership_pool ON pool_membership(pool);

CREATE TABLE IF NOT EXISTS primary_pool (
  headword_id TEXT PRIMARY KEY, pool TEXT NOT NULL, detail TEXT NOT NULL, basis TEXT NOT NULL
);
"""


def _tag_id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(parts).encode()).hexdigest()[:24]


def build(con, report):
    con.executescript(SCHEMA)
    now = datetime.now(timezone.utc).isoformat()

    headwords = [r for r in con.execute('SELECT id, spelling FROM s5b.stage4_headwords')]
    s5b_decision = dict(con.execute(
        "SELECT headword_id, decision || '::' || decision_detail FROM s5b.precise_filter_decision"))
    inflection = {r[0]: r for r in con.execute(
        'SELECT headword_id, is_inflected_surface_form, has_independent_sense, independent_sense_basis '
        'FROM inflection_v2')}
    foundation = {r[0]: r for r in con.execute(
        'SELECT headword_id, is_foundation, meets_coca_top3000, coca_rank, meets_ngsl_core, ngsl_source '
        'FROM foundation_basis')}
    advanced_by_hw = {}
    plain_by_hw = {}
    for sense_ref, hid, is_adv in con.execute(
            'SELECT sense_ref, headword_id, is_advanced_signal FROM sense_basic_advanced'):
        (advanced_by_hw if is_adv else plain_by_hw).setdefault(hid, []).append(sense_ref)

    pm_rows, pp_rows = [], []

    def add_pm(hid, pool, basis, confidence, granularity='headword', sense_ref=None):
        pm_rows.append((_tag_id(hid, pool, sense_ref or ''), hid, pool, granularity, sense_ref,
                         basis, confidence, RULE_VERSION, now))

    for hid, spelling in headwords:
        decision = s5b_decision.get(hid, '')
        is_infl, has_ind, infl_basis = False, False, ''
        if hid in inflection:
            _h, is_infl, has_ind, infl_basis = inflection[hid]
        _h, is_found, meets_coca, coca_rank, meets_ngsl, ngsl_src = foundation[hid]
        adv_senses = advanced_by_hw.get(hid, [])
        plain_senses = plain_by_hw.get(hid, [])

        if decision.startswith('exclude_candidate::명백한_오탈자'):
            add_pm(hid, 'Excluded Pool', 'Stage5B 오탈자/노이즈 판정 재사용', 'rule_based')
            pp_rows.append((hid, 'Excluded Pool', '명백한_오탈자_또는_깨진_문자열', decision))
        elif decision.startswith('review_required::출처간_충돌'):
            add_pm(hid, 'Unresolved Pool', 'Stage5B 출처간 충돌 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Unresolved Pool', '출처간_충돌', decision))
        elif decision.startswith('exclude_candidate::인명_지명_브랜드_기관명'):
            add_pm(hid, 'Excluded Pool', 'Stage5B 고유명사 후보(일반의미 없음) 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Excluded Pool', '인명_지명_브랜드_기관명_후보', decision))
        elif is_infl and not has_ind:
            add_pm(hid, 'Excluded Pool', f'[Stage5C 수정] 독립 의미 없는 단순 활용형: {infl_basis}', 'rule_based')
            pp_rows.append((hid, 'Excluded Pool', '독립의미_없는_단순_활용형_수정판', infl_basis))
        elif decision.startswith('exclude_candidate::사실상_사용되지_않는_고어_폐어'):
            add_pm(hid, 'Excluded Pool', 'Stage5B 고어/폐어(전체 직접의미 archaic) 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Excluded Pool', '사실상_사용되지_않는_고어_폐어', decision))
        elif decision.startswith('exclude_candidate::일반_학습_가치_없는_약어'):
            add_pm(hid, 'Excluded Pool', 'Stage5B 저빈도 약어 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Excluded Pool', '일반_학습_가치_없는_약어', decision))
        elif is_found:
            if plain_senses:
                add_pm(hid, 'Foundation Pool',
                       f'COCA-top3000(rank={coca_rank}) 또는 NGSL 핵심 포함, 기본 의미 {len(plain_senses)}개', 'rule_based')
                pool, detail = 'Foundation Pool', '기초_어휘_기본의미'
                for sr in adv_senses:
                    add_pm(hid, 'Advanced Sense Pool', f'기초 어휘이나 전문분야 의미 보유: {sr}', 'uncertain',
                           granularity='sense', sense_ref=sr)
            elif adv_senses:
                add_pm(hid, 'Advanced Sense Pool', '기초 어휘 빈도이나 직접 의미가 전부 전문분야(기본의미 없음)', 'uncertain')
                pool, detail = 'Advanced Sense Pool', '기초_어휘_전체_전문의미'
            else:
                add_pm(hid, 'Unresolved Pool', 'COCA/NGSL 기초어휘 빈도 기준은 충족하나 직접 사전 의미 없음', 'uncertain')
                pool, detail = 'Unresolved Pool', '기초어휘_빈도만_있고_의미없음'
            pp_rows.append((hid, pool, detail, f'coca_top3000={meets_coca},ngsl_core={meets_ngsl}'))
        elif decision.startswith('separate_pool::극도로_전문적인_용어'):
            add_pm(hid, 'Specialized Pool', 'Stage5B 전문분야 전용(직접의미 전부 topics) 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Specialized Pool', '극도로_전문적인_용어', decision))
        elif decision.startswith('separate_pool::희귀하지만_유효한_단어'):
            add_pm(hid, 'Rare Pool', 'Stage5B 희귀(직접의미 전부 rare) 판정 재사용', 'uncertain')
            pp_rows.append((hid, 'Rare Pool', '희귀하지만_유효한_단어', decision))
        elif decision.startswith('preserve') or decision.startswith('separate_pool::실용적인_약어'):
            add_pm(hid, 'Core Learning Pool',
                   f'[Stage5C] 비기초 어휘이며 직접 일반 의미 확인됨 (독립활용형여부={has_ind})', 'rule_based')
            pp_rows.append((hid, 'Core Learning Pool', '중상급_상급_일반어휘', decision))
        else:
            add_pm(hid, 'Unresolved Pool', '근거 부족 (Stage5B review_required 재사용)', 'uncertain')
            pp_rows.append((hid, 'Unresolved Pool', '근거_부족', decision))

    # Valid Vocabulary Pool = everything except Excluded Pool
    excluded_ids = {r[1] for r in pm_rows if r[2] == 'Excluded Pool'}
    for hid, spelling in headwords:
        if hid not in excluded_ids:
            add_pm(hid, 'Valid Vocabulary Pool', '제외 후보가 아닌 모든 표제어', 'rule_based')

    # Expression Pool: Kaikki multiword entries already built in Stage5B, independent of any
    # component word's foundation status (never filtered on that there) -- carried forward as-is.
    expr_count = con.execute('SELECT COUNT(*) FROM s5b.kaikki_multiword_entries').fetchone()[0]

    con.executemany('INSERT OR IGNORE INTO pool_membership VALUES (?,?,?,?,?,?,?,?,?)', pm_rows)
    con.executemany('INSERT OR IGNORE INTO primary_pool VALUES (?,?,?,?)', pp_rows)
    con.commit()

    pool_counts = {}
    for r in pm_rows:
        key = (r[2], r[3])
        pool_counts[f'{r[2]}::{r[3]}'] = pool_counts.get(f'{r[2]}::{r[3]}', 0) + 1
    primary_counts = {}
    for r in pp_rows:
        primary_counts[r[1]] = primary_counts.get(r[1], 0) + 1
    report['pools'] = {
        'pool_membership_rows': len(pm_rows), 'pool_counts_by_granularity': pool_counts,
        'primary_pool_counts': primary_counts, 'primary_pool_total': len(pp_rows),
        'expression_pool_multiword_entries': expr_count,
        'core_learning_pool_distinct_headwords': primary_counts.get('Core Learning Pool', 0),
    }
