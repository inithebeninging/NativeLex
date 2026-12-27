"""Stage 5B section 5: compare four candidate "foundation vocabulary" exclusion policies
without finalizing any of them. Each policy uses exactly ONE ranking source -- never a sum or
blend across corpora, per task constraint. COCA-top5000 LEMMA rank is used for A/B/C (not
surface, not COCA-sample, not SUBTLEX) because it is the single broadest-coverage ranked list
we have that goes deep enough (1-5050) to cover all three cutoffs without mixing sources.
Policy D reuses the already-established NGSL-1.2 + NGSL-Spoken-1.2 core definition (excluding
NGSL-31k-research, per the standing rule from Stage 5A/5B).

A headword absent from the ranking source is never treated as rank 0 or as "in the top N" --
it simply does not meet that policy's threshold. Every policy exempts headwords already tagged
'심화_의미_학습_후보' in tags_v2 (advanced-sense candidates), per section 5's "기초 단어의 심화
의미 및 표현은 보존한다".
"""
POLICIES = [
    ('A_top1000', 1000), ('B_top2000', 2000), ('C_top3000', 3000),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS policy_threshold_results (
  headword_id TEXT NOT NULL, policy TEXT NOT NULL CHECK (policy IN
    ('A_top1000','B_top2000','C_top3000','D_ngsl_core')),
  meets_threshold INTEGER NOT NULL, exempted_advanced_sense INTEGER NOT NULL,
  final_excluded INTEGER NOT NULL, rank_used INTEGER, source_used TEXT NOT NULL, basis TEXT NOT NULL,
  PRIMARY KEY (headword_id, policy)
);
CREATE INDEX IF NOT EXISTS idx_policy_results_policy ON policy_threshold_results(policy);
"""


def build(dst, report):
    dst.executescript(SCHEMA)
    cur = dst.cursor()
    advanced_sense = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM tags_v2 WHERE tag='심화_의미_학습_후보'")}
    coca_rank = dict(dst.execute(
        "SELECT headword_id, MIN(rank) FROM stage4_frequency_summary "
        "WHERE corpus_edition='COCA-top5000' AND representation='lemma' AND rank IS NOT NULL "
        "GROUP BY headword_id"))
    ngsl_core = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM stage4_frequency_summary "
        "WHERE corpus_edition IN ('NGSL-1.2','NGSL-Spoken-1.2')")}
    all_headwords = [r[0] for r in dst.execute('SELECT id FROM stage4_headwords')]

    rows = []
    for name, cutoff in POLICIES:
        for hid in all_headwords:
            rank = coca_rank.get(hid)
            meets = rank is not None and rank <= cutoff
            exempt = meets and hid in advanced_sense
            rows.append((hid, name, int(meets), int(exempt), int(meets and not exempt), rank,
                          'COCA-top5000(lemma)',
                          f'COCA-top5000 lemma rank={rank}, cutoff<= {cutoff}' if rank is not None
                          else 'COCA-top5000에 랭크 없음(결측, 0으로 간주하지 않음)'))
    for hid in all_headwords:
        meets = hid in ngsl_core
        exempt = meets and hid in advanced_sense
        rows.append((hid, 'D_ngsl_core', int(meets), int(exempt), int(meets and not exempt), None,
                      'NGSL-1.2 + NGSL-Spoken-1.2',
                      'NGSL-1.2 또는 NGSL-Spoken-1.2 포함' if meets else 'NGSL 핵심 목록에 없음'))

    cur.executemany('INSERT OR IGNORE INTO policy_threshold_results VALUES (?,?,?,?,?,?,?,?)', rows)
    dst.commit()

    summary = {}
    for name, _ in POLICIES + [('D_ngsl_core', None)]:
        meets = sum(1 for r in rows if r[1] == name and r[2])
        exempt = sum(1 for r in rows if r[1] == name and r[3])
        excluded = sum(1 for r in rows if r[1] == name and r[4])
        summary[name] = {'meets_threshold': meets, 'exempted_advanced_sense': exempt, 'final_excluded': excluded}
    report['policy_thresholds'] = summary
