"""Stage 9 section 8: Dynamic Question Factory readiness per card. Reuses Stage8's distractor
status machine (synonym+POS-match candidates are already 'ambiguous_answer', never promoted to
usable wrong answers here). A type is 'held' when no safe (non-ambiguous, non-rejected) option
exists, or 'self_assessment_mode' when only risky options exist but the word still deserves
practice -- never a forced single-answer MCQ without a uniqueness check.
"""
import json

import connect

CFG = connect.CFG['question_factory_prep']


def safe_distractors(con, hid, limit=4):
    rows = con.execute(
        "SELECT candidate_headword_id, status, source_kind FROM s8.distractors WHERE target_headword_id=? "
        "AND status IN ('distractor_candidate') LIMIT ?", (hid, limit)).fetchall()
    return rows


def readiness_for_card(con, hid, card):
    safe = safe_distractors(con, hid)
    risky = con.execute(
        "SELECT COUNT(*) FROM s8.distractors WHERE target_headword_id=? AND status='ambiguous_answer'",
        (hid,)).fetchone()[0]

    out = {}
    out['word_to_definition'] = 'ready' if card['senses'] else 'held'
    out['definition_to_word'] = 'ready' if card['senses'] else 'held'
    out['word_to_korean_gloss'] = 'held'  # korean_gloss always null currently -- never fabricated
    out['context_blank'] = 'ready' if card['usage']['examples'] else 'held'
    out['inflection_question'] = 'ready' if card['word']['inflections_and_derivatives'] else 'held'
    out['collocation_choice'] = 'ready' if card['usage']['collocations'] else 'held'
    out['chunk_blank'] = 'ready' if card['usage']['chunks'] else 'held'
    out['sentence_reassembly'] = 'ready' if card['usage']['examples'] else 'held'
    out['listening_dictation'] = 'ready' if card['word']['us_pronunciation_arpabet'] and card['usage']['examples'] else 'held'
    out['spelling_confusion'] = 'ready' if card['contrast']['spelling_confusables'] else 'held'

    if safe:
        out['synonym_distinction'] = 'ready'
        out['context_meaning_choice'] = 'ready'
    elif risky:
        out['synonym_distinction'] = 'self_assessment_mode'
        out['context_meaning_choice'] = 'self_assessment_mode'
    else:
        out['synonym_distinction'] = 'held'
        out['context_meaning_choice'] = 'held'

    return dict(readiness=out, safe_distractor_sample=[dict(headword_id=h, status=s, kind=k) for h, s, k in safe],
                 ambiguous_count_excluded=risky)


def run(con, out_con, phase):
    rows = out_con.execute('SELECT headword_id, card_json FROM cards WHERE phase=?', (phase,)).fetchall()
    results = {}
    for hid, cj in rows:
        card = json.loads(cj)
        results[hid] = readiness_for_card(con, hid, card)
    out_path = connect.ROOT9 / 'output' / f'{phase}_question_readiness.json'
    out_path.write_text(json.dumps(results, ensure_ascii=False, indent=1, default=str))

    import collections
    type_counts = collections.Counter()
    for r in results.values():
        for t, status in r['readiness'].items():
            type_counts[f'{t}::{status}'] += 1
    return {'cards_processed': len(results), 'readiness_counts': dict(type_counts)}


if __name__ == '__main__':
    import argparse
    import sqlite3
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = sqlite3.connect(connect.ROOT9 / 'output' / 'stage9.sqlite')
    rep = run(con, out_con, args.phase)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
