"""Stage 7B section 2: reproduces, with live DB queries (not from memory), the three confirmed
root causes behind Core Learning Pool / Beta600 contamination. See config/vocabulary_quality_policy.json
'root_causes_confirmed' for the full narrative; this script is the evidence-generating code."""
import hashlib
import json
from datetime import datetime, timezone

import connect

CFG = connect.CFG


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def root_cause_1_exact_form(con):
    """Headwords whose WordNet 'direct sense count' is entirely match_method='exact_form'
    (inherited from a different lemma's conjugation table), with zero exact_lemma senses of
    their own -- yet Stage5C counted them as having independent meaning."""
    rows = con.execute("""
        SELECT headword_id FROM (
          SELECT headword_id,
                 SUM(CASE WHEN match_method='exact_form' THEN 1 ELSE 0 END) as form_cnt,
                 SUM(CASE WHEN match_method='exact_lemma' THEN 1 ELSE 0 END) as lemma_cnt
          FROM s5b.headword_dictionary_senses_v2 WHERE register_tags_suppressed=0
          GROUP BY headword_id
        ) WHERE form_cnt>0 AND lemma_cnt=0
    """).fetchall()
    affected = {r[0] for r in rows}
    primary = dict(con.execute('SELECT headword_id, pool FROM primary_pool'))
    infl = dict(con.execute('SELECT headword_id, is_inflected_surface_form FROM inflection_v2'))
    in_core = [h for h in affected if primary.get(h) == 'Core Learning Pool']
    already_flagged_inflected = [h for h in in_core if infl.get(h) == 1]
    return affected, in_core, already_flagged_inflected


def root_cause_1b_grammatical_gloss(con):
    """Kaikki non-form-of senses whose gloss text is itself a grammatical-function description
    (e.g. 'used to form the past perfect tense') -- is_form_of_reference says 0 but the gloss
    proves it is functionally a form-of entry Wiktionary's own flag missed."""
    import re
    patterns = [re.compile(p, re.IGNORECASE) for p in CFG['grammatical_function_gloss_patterns']]
    rows = con.execute("""
        SELECT hm.headword_id, ks.id, ks.gloss FROM s5b.headword_kaikki_matches hm
        JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id
        JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id = e.id
        WHERE hm.match_method='exact_word' AND ks.is_form_of_reference=0 AND e.pos != 'name'
    """).fetchall()
    matched = [(hid, sid, gloss) for hid, sid, gloss in rows
               if gloss and any(p.search(gloss.strip()) for p in patterns)]
    return matched


def root_cause_2_proper_noun(con):
    rows = con.execute("""
        SELECT DISTINCT hm.headword_id FROM s5b.headword_kaikki_matches hm
        JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id
        WHERE e.pos='name' AND hm.match_method='exact_word'
    """).fetchall()
    kaikki_name_hids = {r[0] for r in rows}
    namenet_hids = {r[0] for r in con.execute('SELECT headword_id FROM s5b.headword_namenet_candidates')}
    missed = kaikki_name_hids - namenet_hids
    primary = dict(con.execute('SELECT headword_id, pool FROM primary_pool'))
    import collections
    by_pool = collections.Counter(primary.get(h) for h in kaikki_name_hids)
    return kaikki_name_hids, namenet_hids, missed, by_pool


def root_cause_3_base_form(con):
    """Surface forms registered as an inflection of MULTIPLE different Kaikki entries, where the
    row order (not frequency/canonicality) decided which lemma became 'the' base."""
    rows = con.execute("""
        SELECT f.form, e.word, f.tags_json FROM s5b.kaikki_forms f
        JOIN s5b.kaikki_entries e ON e.id = f.kaikki_entry_id WHERE e.pos != 'name'
    """).fetchall()
    import collections
    by_form = collections.defaultdict(list)
    for form, word, tags_json in rows:
        if form != word:
            by_form[form].append((word, json.loads(tags_json)))
    multi_base = {form: words for form, words in by_form.items() if len({w for w, _ in words}) > 1}
    return multi_base


def run(con, out_con, report):
    now = datetime.now(timezone.utc).isoformat()
    findings = []

    affected, in_core, flagged = root_cause_1_exact_form(con)
    findings.append(('root_cause_1_wordnet_exact_form_double_counted', '확인됨', None, {
        'exact_form_only_headwords': len(affected), 'currently_in_core_pool': len(in_core),
        'already_correctly_flagged_inflected': len(flagged),
        'sample_hids': list(affected)[:10]}))
    report['root_cause_1'] = {
        'exact_form_only_headwords': len(affected), 'currently_in_core_pool': len(in_core),
        'already_correctly_flagged_inflected': len(flagged)}

    grammatical = root_cause_1b_grammatical_gloss(con)
    findings.append(('root_cause_1b_kaikki_grammatical_gloss_not_flagged_form_of', '확인됨', None, {
        'matched_sense_rows': len(grammatical),
        'affected_headwords': len({h for h, _, _ in grammatical}),
        'sample': grammatical[:10]}))
    report['root_cause_1b'] = {'matched_sense_rows': len(grammatical),
                                 'affected_headwords': len({h for h, _, _ in grammatical})}

    kaikki_name_hids, namenet_hids, missed, by_pool = root_cause_2_proper_noun(con)
    findings.append(('root_cause_2_proper_noun_detection_missed_kaikki_pos_name', '확인됨', None, {
        'kaikki_pos_name_headwords': len(kaikki_name_hids), 'namenet_candidate_headwords': len(namenet_hids),
        'missed_by_namenet_mechanism': len(missed), 'current_pool_distribution': dict(by_pool)}))
    report['root_cause_2'] = {'kaikki_pos_name_headwords': len(kaikki_name_hids),
                                'missed_by_namenet_mechanism': len(missed),
                                'current_pool_distribution': dict(by_pool)}

    multi_base = root_cause_3_base_form(con)
    findings.append(('root_cause_3_base_form_resolution_picks_arbitrary_row', '확인됨', None, {
        'surface_forms_with_ambiguous_base': len(multi_base),
        'sample': {k: v for k, v in list(multi_base.items())[:5]}}))
    report['root_cause_3'] = {'surface_forms_with_ambiguous_base': len(multi_base)}

    rows = [(_id('rc', key, now), key, status, hid, json.dumps(ev, ensure_ascii=False, default=str), now)
            for key, status, hid, ev in findings]
    out_con.executemany('INSERT OR REPLACE INTO root_cause_findings VALUES (?,?,?,?,?,?)', rows)
    out_con.commit()
    return report


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con, {})
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
