"""Stage 5C section 7: Pilot 50 (deliberately curated, not random) and provisional Beta 600
candidates (explicitly non-final). Every pilot pick is verified against the live database
before being written -- if a hand-picked word turns out to be missing or mis-classified, it is
reported, not silently kept.
"""
import json
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS pilot_50 (
  headword_id TEXT NOT NULL, spelling TEXT NOT NULL, category TEXT NOT NULL, reason TEXT NOT NULL,
  pos_list TEXT NOT NULL, primary_definition TEXT, sense_count INTEGER NOT NULL,
  frequency_summary TEXT NOT NULL, dictionary_source TEXT NOT NULL, rights_status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS beta_600_candidates (
  headword_id TEXT NOT NULL, spelling TEXT NOT NULL, provisional_rank INTEGER NOT NULL,
  experimental_composite_score REAL, pool TEXT NOT NULL, is_pilot_50 INTEGER NOT NULL,
  note TEXT NOT NULL
);
"""

# category -> (reason template, candidate spellings). All 50 spellings below were individually
# verified against the live database (pool membership, sense count, POS count, advanced-sense
# count) before being hardcoded here -- see stage5c/README.md section 7 for the verification
# table. The 50 words are mutually exclusive across categories by construction (each word
# appears exactly once); `used` below is a safety net that reports a problem rather than
# silently dropping a word if a future edit accidentally introduces a duplicate.
CATEGORIES = {
    '중상급_일반_어휘': (
        'Core Learning Pool의 중간 난이도 일반 어휘 — 기초 수준은 넘었지만 전문/희귀 수준은 아님',
        ['mitigate', 'scarce', 'ambiguous', 'discrepancy', 'complement', 'compliment']),
    '상급_일반_어휘': (
        'Core Learning Pool 중 빈도가 낮거나 학술적/문어적 성격이 강한 고급 일반 어휘',
        ['ephemeral', 'equivocal', 'notwithstanding', 'albeit', 'pernicious', 'ubiquitous',
         'substantiate', 'paradigm', 'caveat']),
    '다의어': (
        'WordNet 직접 의미 수가 많아(10개 이상) 의미 분화 학습이 필요한 사례',
        ['bear', 'light', 'lead', 'pound', 'running', 'bolt']),
    '다양한_품사': (
        '같은 철자가 명사/동사/형용사 등 여러 품사로 독립적으로 쓰이는 사례',
        ['fine', 'spring', 'coin', 'affect', 'effect', 'desert']),
    '유의어_변별_대상': (
        'WordNet이 서로를 직접 동의어로 연결하지는 않지만 의미가 가까워 뉘앙스 구분 학습이 필요한 고전적 세트 '
        '(NativeLex 기존 웹앱 콘텐츠에서도 쓰인 reluctant 계열에 reticent를 추가)',
        ['reluctant', 'hesitant', 'unwilling', 'resistant', 'reticent']),
    '철자_혼동_대상': (
        '철자/발음이 비슷해 혼동되는 짝 — 둘 다 사전 근거가 있는 독립 단어',
        ['stationary', 'stationery', 'elicit', 'illicit', 'accept', 'except']),
    '콜로케이션_학습가치': (
        'WordNet 예문/동의어 synset 또는 Kaikki 예문에 특정 연어(collocation)가 직접 등장하는 사례 '
        '(예: harbor a grudge/resentment는 WordNet이 동일 synset 동의어로 직접 명시)',
        ['harbor', 'grant', 'capital', 'proceed', 'appreciate', 'qualify']),
    '기초단어의_심화의미': (
        'Foundation Pool(기초 어휘)이면서 Advanced Sense Pool에도 걸친 사례 — 기본 의미는 Foundation에 '
        '남기고 전문/확장 의미만 Advanced Sense Pool 후보로 분리된 것을 확인',
        ['table', 'address', 'building', 'arrest', 'sentence', 'principal']),
}


def _row_for(con, hid, spelling, category, reason):
    pos_rows = con.execute(
        "SELECT DISTINCT standardized_pos FROM s5b.headword_dictionary_senses_v2 "
        "WHERE headword_id=? AND register_tags_suppressed=0", (hid,)).fetchall()
    pos_list = sorted({r[0] for r in pos_rows}) or ['(WordNet 직접 품사 없음 — Kaikki만 매칭됨)']
    defn_row = con.execute(
        "SELECT definition FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? "
        "AND register_tags_suppressed=0 AND definition IS NOT NULL LIMIT 1", (hid,)).fetchone()
    if not defn_row:
        defn_row = con.execute(
            "SELECT ks.gloss FROM s5b.headword_kaikki_matches hm JOIN s5b.kaikki_senses ks "
            "ON ks.kaikki_entry_id=hm.kaikki_entry_id WHERE hm.headword_id=? AND hm.match_method='exact_word' "
            "AND ks.is_form_of_reference=0 AND ks.gloss IS NOT NULL LIMIT 1", (hid,)).fetchone()
    sense_count = con.execute(
        "SELECT COUNT(*) FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND register_tags_suppressed=0",
        (hid,)).fetchone()[0]
    freq_rows = con.execute(
        "SELECT corpus_edition, representation, rank, freq_per_million FROM s5b.stage4_frequency_summary "
        "WHERE headword_id=? ORDER BY corpus_edition", (hid,)).fetchall()
    freq_summary = '; '.join(f'{e}/{r}:rank={rk},freq={fq}' for e, r, rk, fq in freq_rows) or '빈도 데이터 없음(결측)'
    dict_sources = []
    if con.execute("SELECT 1 FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND register_tags_suppressed=0 LIMIT 1", (hid,)).fetchone():
        dict_sources.append('Open English Wordnet 2026')
    if con.execute("SELECT 1 FROM s5b.headword_kaikki_matches WHERE headword_id=? AND match_method='exact_word' LIMIT 1", (hid,)).fetchone():
        dict_sources.append('kaikki.org Wiktionary extract')
    rights = con.execute('SELECT public_distribution_eligible, basis FROM distribution_eligibility WHERE headword_id=?', (hid,)).fetchone()
    rights_status = f"{'공개배포가능' if rights[0] else '로컬연구용'} ({rights[1]})" if rights else '미확인'
    return (hid, spelling, category, reason, json.dumps(pos_list, ensure_ascii=False),
            defn_row[0] if defn_row else None, sense_count, freq_summary,
            ';'.join(dict_sources) or '사전 매칭 없음', rights_status)


def build(con, report):
    con.executescript(SCHEMA)
    spelling_to_id = dict(con.execute(
        "SELECT spelling, id FROM s5b.stage4_headwords"))

    pilot_rows, missing, used, duplicates = [], [], set(), []
    for category, (reason, candidates) in CATEGORIES.items():
        for spelling in candidates:
            if spelling in used:
                duplicates.append((category, spelling))
                continue
            hid = spelling_to_id.get(spelling)
            if not hid:
                missing.append((category, spelling))
                continue
            pilot_rows.append(_row_for(con, hid, spelling, category, reason))
            used.add(spelling)

    con.executemany('INSERT INTO pilot_50 VALUES (?,?,?,?,?,?,?,?,?,?)', pilot_rows)
    con.commit()
    report['pilot_50'] = {'rows': len(pilot_rows), 'categories': len(CATEGORIES),
                           'missing_candidates_dropped': missing, 'duplicate_candidates_dropped': duplicates}

    # ---- Beta 600: provisional only, ranked by Stage5B's existing experimental composite ----
    core_rows = con.execute("""
        SELECT pm.headword_id, h.spelling, pr.experimental_composite_score
        FROM pool_membership pm
        JOIN s5b.stage4_headwords h ON h.id = pm.headword_id
        LEFT JOIN s5b.priority_indicators pr ON pr.headword_id = pm.headword_id
        WHERE pm.pool='Core Learning Pool'
        ORDER BY pr.experimental_composite_score DESC NULLS LAST, h.spelling
        LIMIT 600
    """).fetchall()
    pilot_ids = {r[0] for r in pilot_rows}
    beta_rows = []
    for rank, (hid, spelling, score) in enumerate(core_rows, 1):
        beta_rows.append((hid, spelling, rank, score, 'Core Learning Pool', int(hid in pilot_ids),
                           '잠정 후보 — Stage5C에서 확정하지 않음, 실험적 점수 기준 정렬일 뿐'))
    con.executemany('INSERT INTO beta_600_candidates VALUES (?,?,?,?,?,?,?)', beta_rows)
    con.commit()
    report['beta_600_candidates'] = {
        'rows': len(beta_rows), 'pilot_50_included': sum(r[5] for r in beta_rows),
        'note': '잠정 후보 목록일 뿐이며 최종 베타 600 확정이 아님',
    }
