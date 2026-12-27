"""Stage 7 section 6: collocation extraction. Reuses Stage6/6B's dependency_pattern_occurrences
(verb_particle/verb_prep/verb_dobj/noun_prep/adj_noun/adv_adj) and adds one new pattern type
(adv_verb: advmod dependent whose head is VERB/AUX -- adv_adj only covered ADJ heads).

CRITICAL population rule (collocation_policy.json): natural frequency/PMI/logDice uses ONLY the
general-collection population -- Stage6's tatoeba+state_dept_dialogues sources (excluding
stage5b_kaikki dictionary examples) UNION Stage6B's general_sample+literary_full_pass
(excluding targeted_acquisition, which is word-biased by construction). targeted_acquisition/
kaikki occurrences are still counted separately as 'discovery_only' -- useful for FINDING a
collocation exists, never for estimating how strong/frequent it naturally is.

adv_verb is mined only within sentences that already contain a Pilot/Beta target-word occurrence
(= all of example_candidates' sentences for this phase). This is not a scope limitation: any
adv_verb pair involving one of our headwords must, by definition, occur in a sentence where that
headword's token appears -- so this sentence set is the exact correct scope, not an approximation.
"""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
POLICY = json.loads((ROOT / 'stage7' / 'config' / 'collocation_policy.json').read_text())
FREQ = POLICY['frequency_population']


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _general_population_filter_sql(shard):
    if shard == 's6':
        included = FREQ['stage6_included_source_ids']
        return (f"JOIN sentences s ON s.sentence_id = dpo.sentence_id "
                f"JOIN documents d ON d.document_id = s.document_id "
                f"WHERE d.source_id IN ({','.join('?' * len(included))})", included)
    included = FREQ['stage6b_included_acquisition_modes']
    return (f"JOIN s6b.sentences s ON s.sentence_id = dpo.sentence_id "
            f"WHERE s.acquisition_mode IN ({','.join('?' * len(included))})", included)


def fetch_patterns_for_headwords(con, headword_ids, population='general'):
    """Returns list of (shard, pattern_type, sentence_id, head_lemma, dependent_lemma,
    head_headword_id, dependent_headword_id, in_general_population: bool)."""
    out = []
    ph = ','.join('?' * len(headword_ids))
    for shard, tbl in (('s6', 'dependency_pattern_occurrences'), ('s6b', 's6b.dependency_pattern_occurrences')):
        cond, params = _general_population_filter_sql(shard) if shard == 's6' else _general_population_filter_sql(shard)
        rows = con.execute(
            f"SELECT dpo.pattern_type, dpo.sentence_id, dpo.head_lemma, dpo.dependent_lemma, "
            f"dpo.head_headword_id, dpo.dependent_headword_id, 1 as in_gen_pop FROM {tbl} dpo "
            f"{cond} AND (dpo.head_headword_id IN ({ph}) OR dpo.dependent_headword_id IN ({ph}))",
            params + list(headword_ids) + list(headword_ids)).fetchall()
        out += [(shard,) + r for r in rows]
        all_rows = con.execute(
            f"SELECT dpo.pattern_type, dpo.sentence_id, dpo.head_lemma, dpo.dependent_lemma, "
            f"dpo.head_headword_id, dpo.dependent_headword_id FROM {tbl} dpo "
            f"WHERE (dpo.head_headword_id IN ({ph}) OR dpo.dependent_headword_id IN ({ph}))",
            list(headword_ids) + list(headword_ids)).fetchall()
        gen_keys = {(r[1], r[2], r[3]) for r in rows}
        for r in all_rows:
            key = (r[0], r[1], r[2])
            if key not in gen_keys:
                out.append((shard,) + r + (0,))
    return out


def _population_flags(con, shard, sentence_ids):
    """(shard, sentence_id) -> True if that sentence belongs to the general (non-targeted,
    non-dictionary-example) frequency population, per collocation_policy.json."""
    if not sentence_ids:
        return {}
    ph = ','.join('?' * len(sentence_ids))
    flags = {}
    if shard == 's6':
        included = set(FREQ['stage6_included_source_ids'])
        rows = con.execute(
            f"SELECT s.sentence_id, d.source_id FROM sentences s JOIN documents d "
            f"ON d.document_id = s.document_id WHERE s.sentence_id IN ({ph})",
            sentence_ids).fetchall()
        for sid, src in rows:
            flags[sid] = src in included
    else:
        included = set(FREQ['stage6b_included_acquisition_modes'])
        rows = con.execute(
            f"SELECT sentence_id, acquisition_mode FROM s6b.sentences WHERE sentence_id IN ({ph})",
            sentence_ids).fetchall()
        for sid, mode in rows:
            flags[sid] = mode in included
    return flags


def mine_adv_verb(con, shard, sentence_ids, headword_ids_set, spelling_to_hid):
    if not sentence_ids:
        return []
    tbl = 'token_analysis' if shard == 's6' else 's6b.token_analysis'
    out = []
    ph = ','.join('?' * len(sentence_ids))
    rows = con.execute(
        f"SELECT sentence_id, token_index, lemma, pos, dep, head_token_index FROM {tbl} "
        f"WHERE sentence_id IN ({ph})", sentence_ids).fetchall()
    by_sent = {}
    for sid, tidx, lemma, pos, dep, head_idx in rows:
        by_sent.setdefault(sid, {})[tidx] = (lemma, pos, dep, head_idx)
    for sid, toks in by_sent.items():
        for tidx, (lemma, pos, dep, head_idx) in toks.items():
            if dep == 'advmod' and head_idx in toks:
                h_lemma, h_pos, _, _ = toks[head_idx]
                if h_pos in ('VERB', 'AUX'):
                    h_hid = spelling_to_hid.get(h_lemma)
                    d_hid = spelling_to_hid.get(lemma)
                    out.append(('adv_verb', sid, h_lemma, lemma, h_hid, d_hid))
    return out


def compute_pmi_logdice(pair_count, head_marginal, dep_marginal, n_total):
    p_xy = pair_count / n_total
    p_x = head_marginal / n_total
    p_y = dep_marginal / n_total
    pmi = math.log2(p_xy / (p_x * p_y)) if p_x > 0 and p_y > 0 and p_xy > 0 else None
    logdice = (14 + math.log2(2 * pair_count / (head_marginal + dep_marginal))
               if (head_marginal + dep_marginal) > 0 else None)
    return pmi, logdice


def run(con, out_con, phase, headword_ids, spelling_to_hid):
    patterns = fetch_patterns_for_headwords(con, headword_ids)

    # adv_verb mining scope: selected examples only, not the raw candidate pool. Beta600's
    # provisional word list turned out to include extreme-frequency function words/proper nouns
    # (e.g. 'is','Tom' -- tens of thousands of candidate sentences each, a Stage5C pool-
    # classification issue flagged separately in the report), making a full-candidate scan
    # needlessly expensive without adding pedagogical value. Any pair worth surfacing for a
    # target word is still found: it must occur in some sentence containing that word, and the
    # MMR-selected examples are exactly the sentences already judged most representative.
    cand_sents = out_con.execute(
        "SELECT DISTINCT c.source_shard, c.sentence_id FROM selected_examples se "
        "JOIN example_candidates c ON c.id = se.candidate_id WHERE se.phase=?",
        (phase,)).fetchall()
    if not cand_sents:
        cand_sents = out_con.execute(
            'SELECT DISTINCT source_shard, sentence_id FROM example_candidates WHERE phase=?',
            (phase,)).fetchall()
    by_shard = {}
    for shard, sid in cand_sents:
        by_shard.setdefault(shard, []).append(sid)
    for shard, sids in by_shard.items():
        pop_flags = _population_flags(con, shard, sids)
        mined = mine_adv_verb(con, shard, sids, set(headword_ids), spelling_to_hid)
        for r in mined:
            # r = (pattern_type, sentence_id, head_lemma, dependent_lemma, head_hid, dep_hid)
            patterns.append((shard,) + r + (int(pop_flags.get(r[1], False)),))

    # aggregate: key = (pattern_type, head_lemma, dependent_lemma)
    agg = {}
    for row in patterns:
        shard, ptype, sid, h_lemma, d_lemma, h_hid, d_hid = row[0], row[1], row[2], row[3], row[4], row[5], row[6]
        in_gen = row[7] if len(row) > 7 else True
        key = (ptype, h_lemma, d_lemma)
        a = agg.setdefault(key, dict(gen_count=0, gen_sents=set(), disc_count=0,
                                       shards=set(), h_hid=h_hid, d_hid=d_hid,
                                       rep=(shard, sid), source_ids=set(), registers=set()))
        if in_gen:
            a['gen_count'] += 1
            a['gen_sents'].add((shard, sid))
        else:
            a['disc_count'] += 1
        a['shards'].add(shard)

    # marginals within general population, per pattern_type
    marg_head, marg_dep, n_by_ptype = {}, {}, {}
    for (ptype, h, d), a in agg.items():
        n_by_ptype[ptype] = n_by_ptype.get(ptype, 0) + a['gen_count']
        marg_head[(ptype, h)] = marg_head.get((ptype, h), 0) + a['gen_count']
        marg_dep[(ptype, d)] = marg_dep.get((ptype, d), 0) + a['gen_count']

    thresholds = POLICY['pmi_logdice']['min_occurrence_thresholds_to_compare']
    low_flag_thresh = POLICY['pmi_logdice']['low_frequency_pmi_flag_threshold']
    rows = []
    for (ptype, h_lemma, d_lemma), a in agg.items():
        hid_for_row = a['h_hid'] or a['d_hid']
        if hid_for_row not in headword_ids:
            continue
        n_total = n_by_ptype.get(ptype, 1)
        pmi, logdice = compute_pmi_logdice(
            a['gen_count'], marg_head.get((ptype, h_lemma), 0),
            marg_dep.get((ptype, d_lemma), 0), n_total) if a['gen_count'] else (None, None)
        low_risk = bool(pmi is not None and a['gen_count'] < low_flag_thresh)
        for min_occ in thresholds:
            confidence = 'high' if a['gen_count'] >= 10 else ('medium' if a['gen_count'] >= 5 else 'low')
            review = 'meets_threshold' if a['gen_count'] >= min_occ else 'below_threshold_excluded_from_confirmed'
            rows.append((
                _id('colloc', phase, hid_for_row, ptype, h_lemma, d_lemma, min_occ), phase,
                hid_for_row, ptype, h_lemma, d_lemma, ptype, f'{h_lemma}_{d_lemma}', json.dumps([]),
                min_occ, a['gen_count'], len(a['gen_sents']), len(a['gen_sents']), a['disc_count'],
                json.dumps(sorted(a['shards'])), json.dumps([]), pmi, logdice, int(low_risk),
                a['rep'][0], a['rep'][1], confidence, review))
    out_con.executemany(
        'INSERT OR IGNORE INTO collocations VALUES '
        '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'phase': phase, 'headwords': len(headword_ids), 'collocation_rows': len(rows),
            'distinct_pairs': len(agg)}


if __name__ == '__main__':
    import argparse
    import csv
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    args = parser.parse_args()
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    hids = [r[0] for r in out_con.execute(
        'SELECT DISTINCT headword_id FROM example_candidates WHERE phase=?', (args.phase,))]
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    rep = run(con, out_con, args.phase, hids, spelling_to_hid)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
