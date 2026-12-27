"""Stage 5B: multi-level tagging (headword / lexical_unit / sense / surface_form, per task
section 3) plus the precise exclude / separate-pool / preserve decision (section 4). Every
tag records its own evidence level and source so a reviewer can tell at a glance whether a
claim is about the whole headword, a specific WordNet/Kaikki sense, or a corpus surface form.

Hard rules enforced here (see stage5b/README.md section 4 for the full rationale):
- A headword is never deleted; everything gets exactly one row in precise_filter_decision.
- Register tags (archaic/obsolete/rare/specialized) are read ONLY from direct WordNet
  (exact_lemma/exact_form) or direct Kaikki (exact_word) senses -- never from a bridge sense
  (register_tags_suppressed=1), which is the section-3 fix for the 'hath'-via-'have' bug.
- Proper-noun evidence (Namenet) never excludes a headword that also has a direct general
  sense in WordNet or Kaikki; that case is tagged '고유명사_후보' but decided PRESERVE.
- A specialized-topic sense never excludes the whole headword by itself; only an ALL-senses-
  specialized headword with no general sense becomes a separate_pool candidate.
- When Kaikki's direct entries for a spelling are entirely pos='name' while WordNet has a
  direct non-name sense for the same spelling, that is a genuine cross-source disagreement:
  tagged conflict and decided review_required, not silently resolved either way.
"""
import json
import re
from datetime import datetime, timezone

RULE_VERSION = 'stage5b-v1-multilevel-evidence'
NOISE_PATTERN = re.compile(r'&[a-zA-Z]+;?|[*@_]|�|Θ')
NGSL_CORE_EDITIONS = ('NGSL-1.2', 'NGSL-Spoken-1.2')
TOP5000_EDITIONS = ('COCA-top5000',)

SCHEMA = """
CREATE TABLE IF NOT EXISTS tags_v2 (
  id TEXT PRIMARY KEY, level TEXT NOT NULL CHECK (level IN ('headword','lexical_unit','sense','surface_form')),
  target_table TEXT NOT NULL, target_id TEXT NOT NULL, headword_id TEXT NOT NULL,
  tag TEXT NOT NULL, basis TEXT NOT NULL, source TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('rule_based','uncertain')),
  rule_version TEXT NOT NULL, assigned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tags_v2_headword ON tags_v2(headword_id);
CREATE INDEX IF NOT EXISTS idx_tags_v2_tag ON tags_v2(tag);
CREATE INDEX IF NOT EXISTS idx_tags_v2_level ON tags_v2(level);

CREATE TABLE IF NOT EXISTS precise_filter_decision (
  headword_id TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('exclude_candidate','separate_pool','preserve','review_required')),
  decision_detail TEXT NOT NULL,
  basis TEXT NOT NULL, confidence TEXT NOT NULL CHECK (confidence IN ('rule_based','uncertain')),
  rule_version TEXT NOT NULL, assigned_at TEXT NOT NULL
);
"""


def _tag_id(level, target_id, tag):
    import hashlib
    return hashlib.sha256(f'{level}\x1f{target_id}\x1f{tag}'.encode()).hexdigest()[:24]


def build(dst, report):
    dst.executescript(SCHEMA)
    cur = dst.cursor()
    now = datetime.now(timezone.utc).isoformat()
    headwords = dst.execute('SELECT id, spelling FROM stage4_headwords').fetchall()

    # ---- gather per-headword evidence ----
    ngsl_core = {r[0] for r in dst.execute(
        f"SELECT DISTINCT headword_id FROM stage4_frequency_summary WHERE corpus_edition IN "
        f"({','.join('?' * len(NGSL_CORE_EDITIONS))})", NGSL_CORE_EDITIONS)}
    top5000 = {r[0] for r in dst.execute(
        f"SELECT DISTINCT headword_id FROM stage4_frequency_summary WHERE corpus_edition IN "
        f"({','.join('?' * len(TOP5000_EDITIONS))})", TOP5000_EDITIONS)}
    form_links_inflected = {r[0] for r in dst.execute(
        "SELECT headword_id FROM stage5a_vocabulary_tags_reference WHERE tag='활용형'")}

    direct_senses = {}
    for row in dst.execute(
            "SELECT headword_id, id, standardized_pos, definition, synset_id FROM headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        direct_senses.setdefault(row[0], []).append(row)

    namenet_candidates = dict(dst.execute('SELECT headword_id, lemma FROM headword_namenet_candidates'))

    kaikki_direct_entry = {}  # headword_id -> list of (entry_id, pos)
    for hid, eid in dst.execute(
            "SELECT headword_id, kaikki_entry_id FROM headword_kaikki_matches WHERE match_method='exact_word'"):
        pos = dst.execute('SELECT pos FROM kaikki_entries WHERE id=?', (eid,)).fetchone()[0]
        kaikki_direct_entry.setdefault(hid, []).append((eid, pos))

    kaikki_senses_by_entry = {}
    for row in dst.execute(
            "SELECT kaikki_entry_id, id, gloss, normalized_register_tags_json, normalized_region_tags_json, "
            "is_abbreviation, is_form_of_reference, topics_json FROM kaikki_senses"):
        kaikki_senses_by_entry.setdefault(row[0], []).append(row)

    tag_rows, decision_rows = [], []

    def add_tag(level, target_table, target_id, headword_id, tag, basis, source, confidence):
        tag_rows.append((_tag_id(level, target_id, tag), level, target_table, target_id, headword_id,
                          tag, basis, source, confidence, RULE_VERSION, now))

    for hid, spelling in headwords:
        wn_rows = direct_senses.get(hid, [])
        kaikki_entries = kaikki_direct_entry.get(hid, [])
        kaikki_non_name_entries = [e for e in kaikki_entries if e[1] != 'name']
        kaikki_name_only = bool(kaikki_entries) and not kaikki_non_name_entries

        has_wn_direct = bool(wn_rows)
        has_kaikki_direct_general = bool(kaikki_non_name_entries)
        has_any_direct_general = has_wn_direct or has_kaikki_direct_general
        is_namenet_candidate = hid in namenet_candidates
        is_inflected = hid in form_links_inflected

        # ---- sense-level tags (register/topic/abbreviation), direct evidence only ----
        direct_sense_total, archaic_sense_count, specialized_sense_count = 0, 0, 0
        rare_sense_count, abbrev_sense_count = 0, 0
        for eid, pos in kaikki_non_name_entries:
            for srow in kaikki_senses_by_entry.get(eid, []):
                s_id, gloss, reg_json, region_json, is_abbrev, is_form_of, topics_json = srow[1:]
                if is_form_of:
                    continue
                direct_sense_total += 1
                reg_tags = json.loads(reg_json)
                topics = json.loads(topics_json)
                if {'archaic', 'obsolete', 'dated', 'historical'} & set(reg_tags):
                    archaic_sense_count += 1
                    add_tag('sense', 'kaikki_senses', s_id, hid, '고어_폐어',
                            f'Kaikki 직접 항목의 의미 태그: {reg_tags}', 'kaikki_direct', 'rule_based')
                if 'rare' in reg_tags:
                    rare_sense_count += 1
                    add_tag('sense', 'kaikki_senses', s_id, hid, '희귀_어휘',
                            'Kaikki 직접 항목의 rare/uncommon 태그', 'kaikki_direct', 'rule_based')
                if topics:
                    specialized_sense_count += 1
                    add_tag('sense', 'kaikki_senses', s_id, hid, '전문_어휘',
                            f'Kaikki topics: {topics}', 'kaikki_direct', 'rule_based')
                if is_abbrev:
                    abbrev_sense_count += 1
                    add_tag('sense', 'kaikki_senses', s_id, hid, '약어',
                            'Kaikki abbreviation/initialism/acronym/clipping 태그', 'kaikki_direct', 'rule_based')
        for hid2, sid, pos, defn, synset in wn_rows:
            direct_sense_total += 1
            if defn and ('archaic' in defn or 'obsolete' in defn):
                archaic_sense_count += 1
                add_tag('sense', 'headword_dictionary_senses_v2', sid, hid, '고어_폐어',
                        f'WordNet 직접 정의: "{defn[:60]}"', 'wordnet_direct', 'rule_based')
        all_senses_archaic = direct_sense_total > 0 and archaic_sense_count == direct_sense_total
        specialized_sense_only = direct_sense_total > 0 and specialized_sense_count == direct_sense_total
        # A single rare side-sense out of many common ones must NOT demote the whole headword --
        # same "all senses, not just one" guard as archaic/specialized above (this is the Stage5B
        # analogue of the hath/have bug: found during our own validation on 'apple'/'bear', where
        # one rare minor verb sense among 20+ common senses was wrongly promoting the whole word).
        all_senses_rare = direct_sense_total > 0 and rare_sense_count == direct_sense_total
        all_senses_abbreviation = direct_sense_total > 0 and abbrev_sense_count == direct_sense_total

        # ---- headword-level derived tags ----
        if NOISE_PATTERN.search(spelling):
            add_tag('headword', 'stage4_headwords', hid, hid, '오탈자_노이즈',
                    f'철자 "{spelling}"에 비표준 기호/HTML 엔티티 포함', 'string_pattern', 'rule_based')

        if is_inflected:
            tag = '독립_의미가_있는_활용형' if has_any_direct_general else '활용형'
            add_tag('headword', 'stage4_headwords', hid, hid, tag,
                    'Stage4 form_links 활용형 증거' + ('; WordNet/Kaikki 직접 항목 존재' if has_any_direct_general else ''),
                    'stage4_form_links', 'rule_based')

        if has_any_direct_general:
            add_tag('headword', 'stage4_headwords', hid, hid, '일반_어휘',
                    'WordNet 또는 Kaikki에 이 철자의 직접(정확 매칭) 항목 존재', 'wordnet_or_kaikki_direct', 'rule_based')

        is_ngsl = hid in ngsl_core
        n_pos = len({r[2] for r in wn_rows})
        is_polysemous = len(wn_rows) >= 2 or n_pos >= 2
        if is_ngsl:
            add_tag('headword', 'stage4_headwords', hid, hid, '기초_어휘',
                    'NGSL-1.2 또는 NGSL-Spoken-1.2 포함', 'stage4_frequency_ngsl', 'rule_based')
            if is_polysemous:
                add_tag('headword', 'stage4_headwords', hid, hid, '심화_의미_학습_후보',
                        f'기초 어휘이며 WordNet synset {len(wn_rows)}개/품사 {n_pos}종', 'headword_dictionary_senses_v2',
                        'rule_based')

        if is_namenet_candidate:
            add_tag('headword', 'stage4_headwords', hid, hid, '고유명사_후보',
                    f'OEWN 2026-plus에만 존재(표준판에 없음), lemma={namenet_candidates[hid]}', 'namenet_diff', 'rule_based')

        conflict = is_namenet_candidate and has_wn_direct and kaikki_name_only and not kaikki_non_name_entries
        if conflict:
            add_tag('headword', 'stage4_headwords', hid, hid, '출처간_충돌',
                    'WordNet은 일반 의미로 직접 매칭되지만 Kaikki의 해당 철자 항목은 전부 고유명사(pos=name)',
                    'wordnet_vs_kaikki_conflict', 'uncertain')

        # ---- precise_filter_decision ----
        if NOISE_PATTERN.search(spelling):
            decision, detail, basis, conf = 'exclude_candidate', '명백한_오탈자_또는_깨진_문자열', \
                f'철자 "{spelling}" 비표준 기호 포함', 'rule_based'
        elif conflict:
            decision, detail, basis, conf = 'review_required', '출처간_충돌', \
                'WordNet 직접 일반의미 vs Kaikki 전부 고유명사 — 자동 판정 보류', 'uncertain'
        elif is_namenet_candidate and not has_any_direct_general:
            decision, detail, basis, conf = 'exclude_candidate', '인명_지명_브랜드_기관명_후보', \
                'Namenet 증가분 매칭 + WordNet/Kaikki 일반 의미 없음', 'uncertain'
        elif is_namenet_candidate and has_any_direct_general:
            decision, detail, basis, conf = 'preserve', '고유명사와_일반어휘_의미_공존', \
                '고유명사 후보이지만 일반 의미도 직접 확인됨 — 보존', 'rule_based'
        elif is_inflected and not has_any_direct_general:
            decision, detail, basis, conf = 'exclude_candidate', '독립의미_없는_단순_활용형', \
                'Stage4 활용형 증거만 있고 WordNet/Kaikki 독립 항목 없음', 'uncertain'
        elif all_senses_archaic:
            decision, detail, basis, conf = 'exclude_candidate', '사실상_사용되지_않는_고어_폐어', \
                f'직접 확인된 의미 {direct_sense_total}개가 전부 archaic/obsolete/dated/historical', 'uncertain'
        elif specialized_sense_only:
            decision, detail, basis, conf = 'separate_pool', '극도로_전문적인_용어', \
                'Kaikki 직접 의미가 전부 topics(전문분야) 태그 보유, 일반 의미 없음', 'uncertain'
        elif all_senses_rare:
            decision, detail, basis, conf = 'separate_pool', '희귀하지만_유효한_단어', \
                f'직접 확인된 의미 {direct_sense_total}개가 전부 rare/uncommon', 'uncertain'
        elif all_senses_abbreviation:
            if is_ngsl or hid in top5000:
                decision, detail, basis, conf = 'separate_pool', '실용적인_약어', \
                    f'직접 확인된 의미 {direct_sense_total}개가 전부 약어이며 NGSL 또는 COCA-top5000 고빈도', 'uncertain'
            else:
                decision, detail, basis, conf = 'exclude_candidate', '일반_학습_가치_없는_약어', \
                    f'직접 확인된 의미 {direct_sense_total}개가 전부 약어이며 고빈도 증거 없음', 'uncertain'
        elif has_any_direct_general:
            decision, detail, basis, conf = 'preserve', '중상급_상급_어휘_또는_확장의미', \
                'WordNet 또는 Kaikki 직접 일반 의미 확인됨', 'rule_based'
        else:
            decision, detail, basis, conf = 'review_required', '근거_부족', \
                '사전 미등재·고유명사아님·노이즈아님·활용형아님 — 보류', 'uncertain'
        decision_rows.append((hid, decision, detail, basis, conf, RULE_VERSION, now))

    cur.executemany('INSERT OR IGNORE INTO tags_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?)', tag_rows)
    cur.executemany('INSERT OR IGNORE INTO precise_filter_decision VALUES (?,?,?,?,?,?,?)', decision_rows)
    dst.commit()

    tag_counts = {}
    for r in tag_rows:
        tag_counts[r[5]] = tag_counts.get(r[5], 0) + 1
    decision_counts = {}
    for r in decision_rows:
        key = f'{r[1]}::{r[2]}'
        decision_counts[key] = decision_counts.get(key, 0) + 1
    report['classification_v2'] = {'tag_rows': len(tag_rows), 'tag_counts': tag_counts,
                                     'decision_rows': len(decision_rows), 'decision_counts': decision_counts}
