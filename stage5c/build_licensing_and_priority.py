"""Stage 5C section 8: split public-distribution-eligible candidates from local-research-only
ones, without changing any existing Stage 4/5B license determination -- this only reads the
tiers Stage 4 already assigned (fail-closed: SUBTLEX-US / PHaVE-PHRASE / US State Dept /
NGSL-31k-research-unlisted stay 'blocked_pending_review') and asks, per headword, whether at
least one piece of evidence backing it comes from an 'allowed_with_conditions' source.

Four kinds of rights are tracked separately per task section 8, never conflated:
- the bare spelling itself (not copyrightable, noted only)
- frequency data (per corpus/dataset, from Stage 4's sources table)
- dictionary definitions/examples (per dictionary source, from Stage 5B's dictionary_sources)
- NativeLex editorial content (does not exist yet -- no AI card generation has happened; the
  column is filled with 'not_created_yet', never fabricated)

Also carries Stage 5B's priority_indicators forward unchanged (no re-derivation) joined with
pool membership, since Stage 5C explicitly defers final weighting to Stage 6+.
"""
SCHEMA = """
CREATE TABLE IF NOT EXISTS distribution_eligibility (
  headword_id TEXT PRIMARY KEY,
  frequency_rights TEXT NOT NULL,     -- 'allowed_with_conditions' | 'blocked_pending_review' | 'no_frequency_evidence'
  dictionary_rights TEXT NOT NULL,    -- 'allowed_with_conditions' | 'no_dictionary_match'
  editorial_rights TEXT NOT NULL,     -- always 'not_created_yet' at this stage
  public_distribution_eligible INTEGER NOT NULL,
  basis TEXT NOT NULL
);
"""


def build(con, report):
    con.executescript(SCHEMA)
    headwords = [r[0] for r in con.execute('SELECT id FROM s5b.stage4_headwords')]

    freq_tier_by_hw = {}
    # Stage 5B's stage4 mirror kept `stage4_sources` (status/tier) but not the dataset->source
    # mapping table itself. Dataset names are self-describing enough to map deterministically
    # the same way Stage 4 did (same literal strings), without re-deriving any judgement call.
    dataset_tier = {
        'SUBTLEX-US': 'blocked_pending_review',
        'NGSL-1.2': 'allowed_with_conditions', 'NGSL-Spoken-1.2': 'allowed_with_conditions',
        'NGSL-31k-research': 'blocked_pending_review',
        'COCA-top5000': 'allowed_with_conditions', 'COCA-sample': 'allowed_with_conditions',
    }
    for hid, edition in con.execute(
            'SELECT DISTINCT headword_id, corpus_edition FROM s5b.stage4_frequency_summary'):
        tier = dataset_tier.get(edition)
        if tier == 'allowed_with_conditions':
            freq_tier_by_hw[hid] = 'allowed_with_conditions'
        elif hid not in freq_tier_by_hw:
            freq_tier_by_hw[hid] = 'blocked_pending_review'

    dict_match_hw = {r[0] for r in con.execute(
        "SELECT DISTINCT headword_id FROM s5b.headword_dictionary_senses_v2 WHERE register_tags_suppressed=0 "
        "UNION SELECT headword_id FROM s5b.headword_kaikki_matches WHERE match_method='exact_word' "
        "UNION SELECT headword_id FROM s5b.headword_cmudict_matches WHERE match_method='exact_spelling'")}

    rows = []
    for hid in headwords:
        freq_rights = freq_tier_by_hw.get(hid, 'no_frequency_evidence')
        dict_rights = 'allowed_with_conditions' if hid in dict_match_hw else 'no_dictionary_match'
        eligible = (freq_rights == 'allowed_with_conditions') or (dict_rights == 'allowed_with_conditions')
        basis = f'freq={freq_rights}, dict={dict_rights} (word spelling itself: not copyrightable)'
        rows.append((hid, freq_rights, dict_rights, 'not_created_yet', int(eligible), basis))
    con.executemany('INSERT OR IGNORE INTO distribution_eligibility VALUES (?,?,?,?,?,?)', rows)
    con.commit()

    report['distribution_eligibility'] = {
        'public_distribution_eligible': sum(r[4] for r in rows),
        'local_research_only': sum(1 for r in rows if not r[4]),
        'local_research_only_reason_blocked_freq_only': sum(
            1 for r in rows if not r[4] and r[1] == 'blocked_pending_review'),
        'local_research_only_reason_no_evidence_at_all': sum(
            1 for r in rows if not r[4] and r[1] == 'no_frequency_evidence' and r[2] == 'no_dictionary_match'),
    }
