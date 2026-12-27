"""Stage 5A step 2: multi-tag classification + preliminary learning-status assignment.

Only assigns a tag/status when the current data (Stage 4 frequency/inflection evidence +
this stage's WordNet matches) actually supports it. Categories with no reliable automatic
signal yet (proper nouns, brands, institutions, practical abbreviations, specialized
vocabulary, rare vocabulary via a frequency cutoff) are deliberately left unassigned this
round -- see stage5/README.md section 5 for the per-category justification. Nothing is ever
deleted; every headword keeps at least one tag row (falling back to '판정불확실').
"""
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

RULE_VERSION = 'stage5a-v1-evidence-only'
TAGS = ['일반 어휘', '기초 어휘', '심화 의미 학습 후보', '인명', '지명', '브랜드', '기관명',
        '약어', '실용 약어', '활용형', '독립 의미가 있는 활용형', '고어', '전문 어휘',
        '희귀 어휘', '오탈자 또는 문자열 노이즈', '판정불확실']
STATUSES = ['include_candidate', 'exclude_candidate', 'review_required', 'foundation_only',
            'advanced_sense_candidate', 'specialized_candidate']

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS vocabulary_tags (
  headword_id TEXT NOT NULL,
  tag TEXT NOT NULL CHECK (tag IN ({', '.join(repr(t) for t in TAGS)})),
  basis TEXT NOT NULL, source TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('rule_based','uncertain')),
  rule_version TEXT NOT NULL, assigned_at TEXT NOT NULL,
  PRIMARY KEY (headword_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_vocabulary_tags_headword ON vocabulary_tags(headword_id);
CREATE INDEX IF NOT EXISTS idx_vocabulary_tags_tag ON vocabulary_tags(tag);

CREATE TABLE IF NOT EXISTS vocabulary_learning_status (
  headword_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ({', '.join(repr(s) for s in STATUSES)})),
  basis TEXT NOT NULL, rule_version TEXT NOT NULL, assigned_at TEXT NOT NULL
);
"""

# Objective, visually-verifiable string-corruption signals only (HTML-entity leftovers,
# stray '@'/'*'/'_' characters). Plain accented letters (café, attaché, blasé) are NOT
# flagged -- those are real words, not corruption.
NOISE_PATTERN = re.compile(r'&[a-zA-Z]+;?|[*@_]|�|Θ')
ABBREVIATION_PATTERN = re.compile(r'^[A-Z]{2,6}$')
NGSL_CORE_EDITIONS = ('NGSL-1.2', 'NGSL-Spoken-1.2')  # NGSL-31k-research deliberately excluded


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def build(dst, report):
    dst.executescript(SCHEMA)
    cur = dst.cursor()
    assigned_at = now_iso()

    headwords = dst.execute('SELECT id, spelling FROM stage4_headwords').fetchall()
    ngsl_core_ids = {r[0] for r in dst.execute(
        f"SELECT DISTINCT headword_id FROM stage4_frequency_summary WHERE corpus_edition IN "
        f"({','.join('?' * len(NGSL_CORE_EDITIONS))})", NGSL_CORE_EDITIONS)}
    inflected_ids = {r[0] for r in dst.execute(
        "SELECT headword_id FROM stage4_vocabulary_classification WHERE category='활용형'")}
    exact_matched_headwords = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches "
        "WHERE match_method IN ('exact_lemma','exact_form')")}
    sense_count_by_headword = {}
    pos_set_by_headword = {}
    for hid, synset_id, pos in dst.execute(
            "SELECT headword_id, synset_id, standardized_pos FROM headword_dictionary_senses"):
        sense_count_by_headword.setdefault(hid, set()).add(synset_id)
        pos_set_by_headword.setdefault(hid, set()).add(pos)
    archaic_headwords = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM headword_dictionary_senses WHERE definition LIKE '%archaic%'")}
    abbreviation_wn_exact = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM headword_wordnet_matches WHERE match_method='exact_lemma'")}

    tag_rows, status_rows = [], []
    tag_counter = {t: 0 for t in TAGS}
    status_counter = {s: 0 for s in STATUSES}

    def add_tag(hid, tag, basis, source, confidence):
        tag_rows.append((hid, tag, basis, source, confidence, RULE_VERSION, assigned_at))
        tag_counter[tag] += 1

    for hid, spelling in headwords:
        tags_here = []

        if NOISE_PATTERN.search(spelling):
            add_tag(hid, '오탈자 또는 문자열 노이즈',
                    f'철자 "{spelling}"에 HTML 엔티티 잔재 또는 비표준 기호(&;, *, @, _) 포함',
                    'string_pattern_rule', 'rule_based')
            tags_here.append('오탈자 또는 문자열 노이즈')

        has_wn_match = hid in exact_matched_headwords
        is_inflected = hid in inflected_ids
        has_independent_wn_entry = has_wn_match  # exact_lemma/exact_form match on this exact spelling

        if is_inflected:
            if has_independent_wn_entry:
                add_tag(hid, '독립 의미가 있는 활용형',
                        'Stage4 form_links 활용형 증거 + WordNet에 이 철자 자체의 독립 lemma/sense 존재',
                        'stage4_form_links+wordnet_exact_match', 'rule_based')
                tags_here.append('독립 의미가 있는 활용형')
            else:
                add_tag(hid, '활용형', 'Stage4 form_links 활용형 증거만 존재, WordNet 독립 항목 없음',
                        'stage4_form_links', 'rule_based')
                tags_here.append('활용형')

        if has_wn_match:
            add_tag(hid, '일반 어휘', 'WordNet 표제어와 정확한 철자 또는 원형 매칭 성공',
                    'wordnet_exact_or_bridge_match', 'rule_based')
            tags_here.append('일반 어휘')

        is_ngsl_core = hid in ngsl_core_ids
        n_senses = len(sense_count_by_headword.get(hid, set()))
        n_pos = len(pos_set_by_headword.get(hid, set()))
        is_polysemous = n_senses >= 2 or n_pos >= 2
        if is_ngsl_core:
            add_tag(hid, '기초 어휘', 'NGSL-1.2 핵심 또는 NGSL-Spoken-1.2 목록에 포함 (NGSL-31k-research는 제외)',
                    'stage4_frequency_summary(NGSL-1.2|NGSL-Spoken-1.2)', 'rule_based')
            tags_here.append('기초 어휘')
            if is_polysemous:
                add_tag(hid, '심화 의미 학습 후보',
                        f'기초 어휘이면서 WordNet상 synset {n_senses}개 / 품사 {n_pos}종 보유(다의어)',
                        'headword_dictionary_senses', 'rule_based')
                tags_here.append('심화 의미 학습 후보')

        if hid in archaic_headwords:
            add_tag(hid, '고어', 'WordNet 정의문에 "archaic" 명시', 'headword_dictionary_senses', 'rule_based')
            tags_here.append('고어')

        if ABBREVIATION_PATTERN.match(spelling) and hid in abbreviation_wn_exact:
            add_tag(hid, '약어',
                    f'전체 대문자 2~6자({spelling})이며 WordNet 표제어 자체가 이 대문자 형태 — 확정 아님, 검토 필요',
                    'string_pattern+wordnet_exact_match', 'uncertain')
            tags_here.append('약어')

        if not tags_here:
            add_tag(hid, '판정불확실',
                    '현재 데이터로는 16개 분류 중 어느 것도 확정할 근거 없음 (고유명사/지명/브랜드/기관명/실용약어/'
                    '전문어휘/희귀어휘 판정용 외부 목록 없음, 빈도 하한선 미확정)',
                    'none', 'uncertain')
            tags_here.append('판정불확실')

        # ---- learning_status: first matching rule wins ----
        if '오탈자 또는 문자열 노이즈' in tags_here:
            status, basis = 'exclude_candidate', '문자열 노이즈로 분류되어 학습 후보에서 제외 후보로 둠'
        elif is_ngsl_core and is_polysemous:
            status, basis = 'advanced_sense_candidate', '기초 어휘이나 다의어 — 심화 의미 학습 후보로 보존'
        elif is_ngsl_core:
            status, basis = 'foundation_only', '기초 어휘이며 추가 의미 증거 없음'
        elif has_wn_match:
            status, basis = 'include_candidate', 'WordNet에 독립된 실제 의미가 확인된 일반 어휘'
        elif is_inflected:
            status, basis = 'review_required', '활용형이며 원형 처리 결과를 기다리는 중'
        else:
            status, basis = 'review_required', 'WordNet 미등재·NGSL 미포함·노이즈 아님 — 근거 부족으로 보류'
        status_rows.append((hid, status, basis, RULE_VERSION, assigned_at))
        status_counter[status] += 1

    cur.executemany('INSERT OR IGNORE INTO vocabulary_tags VALUES (?,?,?,?,?,?,?)', tag_rows)
    cur.executemany('INSERT OR IGNORE INTO vocabulary_learning_status VALUES (?,?,?,?,?)', status_rows)
    dst.commit()
    report['tags'] = {'rows_inserted': len(tag_rows), 'counts': tag_counter}
    report['learning_status'] = {'rows_inserted': len(status_rows), 'counts': status_counter}


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/nativelex_dictionary.sqlite'))
    args = parser.parse_args()
    conn = sqlite3.connect(args.db)
    rep = {}
    build(conn, rep)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
