"""Stage 9 section 5/11: assembles final learning cards per config/card_schema.json. No field
is fabricated -- if the underlying stage never produced korean_gloss/etymology/nuance, the card
carries null and the corresponding completeness flag is false, never a guessed value.
"""
import json

import connect

SCHEMA_VERSION = connect.CFG['card_schema_version']


def word_level(con, hid, spelling):
    pron_rows = con.execute(
        "SELECT ce.variant_index, ce.phonemes, ce.stress_pattern FROM s5b.headword_cmudict_matches hm "
        "JOIN s5b.cmudict_entries ce ON ce.id = hm.cmudict_id WHERE hm.headword_id=? AND "
        "hm.match_method='exact_spelling'", (hid,)).fetchall()
    variants = [dict(variant=v, phonemes=p.split(), stress_pattern=st) for v, p, st in pron_rows]

    pos_list = sorted({r[0] for r in con.execute(
        "SELECT standardized_pos FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND "
        "match_method='exact_lemma' AND register_tags_suppressed=0", (hid,))})

    infl = con.execute(
        "SELECT headword_id FROM inflection_v2 WHERE base_headword_id=?", (hid,)).fetchall()
    infl_spellings = []
    for (fhid,) in infl:
        r = con.execute('SELECT spelling FROM s5b.stage4_headwords WHERE id=?', (fhid,)).fetchone()
        if r:
            infl_spellings.append(dict(headword_id=fhid, spelling=r[0]))

    return dict(
        headword_id=hid, spelling=spelling,
        us_pronunciation_arpabet=variants[0]['phonemes'] if variants else None,
        ipa=None, stress_pattern=variants[0]['stress_pattern'] if variants else None,
        pronunciation_variants=variants, pos_list=pos_list, etymology=None,
        inflections_and_derivatives=infl_spellings)


def sense_level(con, out_con, hid):
    out = []
    for sid, pos, definition, syn_json in con.execute(
            "SELECT id, standardized_pos, definition, synonyms_json FROM s5b.headword_dictionary_senses_v2 "
            "WHERE headword_id=? AND match_method='exact_lemma' AND register_tags_suppressed=0", (hid,)):
        full_sid = f'wn::{sid}'
        status_row = out_con.execute(
            'SELECT status, basis FROM sense_status WHERE headword_id=? AND sense_id=?', (hid, full_sid)).fetchone()
        status, basis = status_row if status_row else ('unavailable', 'no basis')
        out.append(dict(sense_id=full_sid, pos=pos, english_definition=definition, korean_gloss=None,
                          core_meaning=definition, advanced_or_peripheral_meaning=None, register=[],
                          connotation=None, nuance=None, usage_context=None,
                          source='Open English Wordnet 2026', verification_status=status,
                          needs_editorial=(status in ('review_required', 'unavailable'))))
    for hid2, sid, gloss, topics_json in con.execute(
            "SELECT hm.headword_id, ks.id, ks.gloss, ks.topics_json FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id=hm.kaikki_entry_id "
            "JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id=e.id "
            "WHERE hm.headword_id=? AND hm.match_method='exact_word' AND e.pos != 'name' "
            "AND ks.is_form_of_reference=0", (hid,)):
        if not gloss:
            continue  # no definition text -- never include a sense without grounded evidence
        full_sid = f'kaikki::{sid}'
        status_row = out_con.execute(
            'SELECT status FROM sense_status WHERE headword_id=? AND sense_id=?', (hid, full_sid)).fetchone()
        if not status_row:
            continue
        topics = json.loads(topics_json or '[]')
        out.append(dict(sense_id=full_sid, pos=None, english_definition=gloss, korean_gloss=None,
                          core_meaning=gloss if not topics else None,
                          advanced_or_peripheral_meaning=gloss if topics else None, register=[],
                          connotation=None, nuance=None, usage_context=None, source='Wiktionary (kaikki.org)',
                          verification_status=status_row[0], needs_editorial=(status_row[0] in
                          ('review_required', 'unavailable'))))
    return out


def usage_level(con, out_con, hid, phase):
    examples = []
    for rank, shard, sid, cid, method in out_con.execute(
            "SELECT rank, source_shard, sentence_id, candidate_id, method FROM selected_examples_public "
            "WHERE headword_id=? ORDER BY rank", (hid,)):
        text_tbl = 's6.sentences' if shard == 's6' else 's6b.sentences'
        text = con.execute(f'SELECT original_text FROM {text_tbl} WHERE sentence_id=?', (sid,)).fetchone()
        score_row = con.execute('SELECT distribution_status FROM s7.example_candidates WHERE id=?', (cid,)).fetchone()
        examples.append(dict(rank=rank, source_shard=shard, sentence_id=sid, text=text[0] if text else None,
                               distribution_status=score_row[0] if score_row else None, selection_method=method))

    collocations = [dict(head=h, dependent=d, pattern_type=pt, logdice=round(ld, 2) if ld else None,
                           confidence=conf)
                     for h, d, pt, ld, conf in con.execute(
                         "SELECT head_lemma, dependent_lemma, pattern_type, logdice, confidence FROM s7.collocations "
                         "WHERE headword_id=? AND phase=? AND review_status='meets_threshold' AND "
                         "min_occurrence_threshold=5", (hid, phase))]

    chunks = [dict(phrase=ph, pattern_type=pt, confirmed=bool(c))
               for ph, pt, c in con.execute(
                   "SELECT c.phrase, c.pattern_type, c.confirmed FROM s7.chunks c "
                   "WHERE c.linked_headword_ids_json LIKE ? AND c.confirmed=1", (f'%{hid}%',))]
    phrasal = [c for c in chunks if c['pattern_type'] == 'phrasal_verb']

    grammar = [dict(other_headword=b, feature=feat, value=va)
                for a, b, feat, va in con.execute(
                    "SELECT headword_id_a, headword_id_b, feature, value_a FROM s8.grammar_collocation_compare "
                    "WHERE headword_id_a=?", (hid,))]

    return dict(examples=examples, collocations=collocations, chunks=chunks, phrasal_verbs=phrasal,
                 grammar_patterns=grammar)


def contrast_level(con, out_con, hid, spelling):
    spelling_by_hid = {}

    def sp(h):
        if h not in spelling_by_hid:
            r = con.execute('SELECT spelling FROM s5b.stage4_headwords WHERE id=?', (h,)).fetchone()
            spelling_by_hid[h] = r[0] if r else None
        return spelling_by_hid[h]

    synonyms, antonyms = [], []
    for t, rtype, sim in con.execute(
            "SELECT target_headword_id, relation_type, similarity_score FROM s8.semantic_relations "
            "WHERE source_headword_id=? AND relation_type IN ('synonym','near_synonym','antonym')", (hid,)):
        entry = dict(headword_id=t, spelling=sp(t), relation_type=rtype, similarity=sim)
        (antonyms if rtype == 'antonym' else synonyms).append(entry)

    spell_conf = [dict(headword_id=(b if a == hid else a), spelling=sp(b if a == hid else a),
                         levenshtein=lev, status=status)
                   for a, b, lev, status in con.execute(
                       "SELECT headword_id_a, headword_id_b, levenshtein, status FROM s8.spelling_confusion "
                       "WHERE (headword_id_a=? OR headword_id_b=?) AND status != 'excluded_pure_inflection'",
                       (hid, hid))]

    pron_conf = [dict(headword_id=(b if a == hid else a), spelling=sp(b if a == hid else a), relation=rel)
                  for a, b, rel in con.execute(
                      "SELECT headword_id_a, headword_id_b, relation FROM s8.pronunciation_confusion "
                      "WHERE headword_id_a=? OR headword_id_b=?", (hid, hid))]

    expl_ids = [r[0] for r in out_con.execute(
        'SELECT id FROM explanations WHERE ref_headword_a=? OR ref_headword_b=?', (hid, hid))]

    validated = [r[0] for r in con.execute(
        "SELECT candidate_headword_id FROM s8.distractors WHERE target_headword_id=? AND "
        "status='validated_distractor'", (hid,))]

    return dict(synonyms=synonyms, antonyms=antonyms, spelling_confusables=spell_conf,
                 pronunciation_confusables=pron_conf, comparison_explanation_ids=expl_ids,
                 context_distinctions=[], validated_distractors=validated)


def completeness(word, senses, usage, contrast):
    return dict(
        has_definition=any(s['english_definition'] for s in senses),
        has_pronunciation=word['us_pronunciation_arpabet'] is not None,
        example_count=len(usage['examples']),
        has_collocation=len(usage['collocations']) > 0,
        has_chunk=len(usage['chunks']) > 0,
        has_semantic_relation=(len(contrast['synonyms']) + len(contrast['antonyms'])) > 0,
        has_spelling_confusion=len(contrast['spelling_confusables']) > 0,
        has_pronunciation_confusion=len(contrast['pronunciation_confusables']) > 0,
        has_nuance=any(s['nuance'] for s in senses),
        question_ready_types=[t for t, ok in [
            ('word_to_definition', any(s['english_definition'] for s in senses)),
            ('context_blank', len(usage['examples']) > 0),
            ('collocation_choice', len(usage['collocations']) > 0),
            ('spelling_confusion', len(contrast['spelling_confusables']) > 0),
            ('synonym_distinction', len(contrast['synonyms']) > 0),
        ] if ok],
        distribution_rights='public_examples_available' if usage['examples'] else 'no_public_example')


def assemble(con, out_con, hid, spelling, phase):
    word = word_level(con, hid, spelling)
    senses = sense_level(con, out_con, hid)
    usage = usage_level(con, out_con, hid, phase)
    contrast = contrast_level(con, out_con, hid, spelling)
    comp = completeness(word, senses, usage, contrast)
    card = dict(schema_version=SCHEMA_VERSION, word=word, senses=senses, usage=usage,
                contrast=contrast, completeness=comp)
    return card, comp


def run(con, out_con, hid_spelling_map, phase):
    rows = []
    for hid, spelling in hid_spelling_map.items():
        card, comp = assemble(con, out_con, hid, spelling, phase)
        rows.append((hid, spelling, phase, json.dumps(card, ensure_ascii=False, default=str),
                      json.dumps(comp, ensure_ascii=False, default=str), SCHEMA_VERSION))
    out_con.executemany('INSERT OR REPLACE INTO cards VALUES (?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'cards_assembled': len(rows)}


if __name__ == '__main__':
    import argparse
    import schema
    from pathlib import Path
    import wordlist
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    hid_map = (wordlist.pilot50_spelling_to_hid(con) if args.phase == 'pilot_50'
               else wordlist.beta600_v2_spelling_to_hid(con))
    hid_spelling_map = {h: s for s, h in hid_map.items()}
    rep = run(con, out_con, hid_spelling_map, args.phase)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
