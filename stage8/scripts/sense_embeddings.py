"""Stage 8 section 2: sense / context / aggregate embeddings for Pilot50 + corrected Beta600
only. Reuses Stage7's exact model (no new download). Polysemous words keep one vector PER SENSE
-- never a single blended vector. WordNet and Kaikki senses are embedded separately and never
auto-merged even when their cosine similarity is high (that decision is relation-layer work, not
embedding-layer work).
"""
import hashlib
import json
import re

import connect
import wordlist

CFG = connect.REL_CFG
MODEL_NAME = CFG['embedding_model']['model']
MODEL_VERSION = MODEL_NAME + '@' + str(CFG['embedding_model']['embedding_dim'])

GRAM_PATTERNS = None  # loaded lazily from stage7b config reused via s7b for consistency


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _vec_to_blob(v):
    return v.astype('float32').tobytes()


def collect_senses(con, headword_ids):
    """Returns list of dicts: sense_id, headword_id, pos, source('wordnet'/'kaikki'), text."""
    ph = ','.join('?' * len(headword_ids))
    senses = []
    for hid, lemma, pos, sid, definition, syn_json, ex_json in con.execute(
            f"SELECT headword_id, wn_lemma, standardized_pos, id, definition, synonyms_json, examples_json "
            f"FROM s5b.headword_dictionary_senses_v2 WHERE headword_id IN ({ph}) "
            f"AND register_tags_suppressed=0 AND match_method='exact_lemma'", headword_ids):
        syns = ' '.join(json.loads(syn_json or '[]'))
        exs = ' '.join(json.loads(ex_json or '[]'))
        text = f'{definition} {syns} {exs}'.strip()
        senses.append(dict(sense_id=f'wn::{sid}', headword_id=hid, pos=pos, source='wordnet', text=text,
                            definition=definition))

    gram_patterns = [re.compile(p, re.IGNORECASE) for p in
                      json.loads((connect.ROOT / 'stage7b' / 'config' / 'vocabulary_quality_policy.json')
                                 .read_text())['grammatical_function_gloss_patterns']]

    rows = con.execute(
        f"SELECT hm.headword_id, e.pos, ks.id, ks.gloss, ks.is_form_of_reference FROM s5b.headword_kaikki_matches hm "
        f"JOIN s5b.kaikki_entries e ON e.id = hm.kaikki_entry_id "
        f"JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id = e.id "
        f"WHERE hm.headword_id IN ({ph}) AND hm.match_method='exact_word' AND e.pos != 'name'", headword_ids
    ).fetchall()
    for hid, pos, sid, gloss, is_form_of in rows:
        if is_form_of:
            continue
        if gloss and any(p.search(gloss.strip()) for p in gram_patterns):
            continue
        senses.append(dict(sense_id=f'kaikki::{sid}', headword_id=hid, pos=pos, source='kaikki',
                            text=gloss or '', definition=gloss or ''))
    return senses


def collect_context_items(con, phase):
    if phase == 'pilot_50':
        rows = con.execute(
            "SELECT se.headword_id, c.source_shard, c.sentence_id, c.token_index "
            "FROM s7.selected_examples se JOIN s7.example_candidates c ON c.id = se.candidate_id "
            "WHERE se.phase='pilot_50' AND se.mmr_lambda=0.7").fetchall()
    else:
        rows = con.execute(
            "SELECT se.headword_id, c.source_shard, c.sentence_id, c.token_index "
            "FROM s7.selected_examples se JOIN s7.example_candidates c ON c.id = se.candidate_id "
            "WHERE se.phase='beta_600' AND se.mmr_lambda=0.7").fetchall()
    out = []
    for hid, shard, sid, tidx in rows:
        text_tbl = 's6.sentences' if shard == 's6' else 's6b.sentences'
        text = con.execute(f'SELECT original_text FROM {text_tbl} WHERE sentence_id=?', (sid,)).fetchone()
        out.append(dict(ctx_id=f'{shard}::{sid}::{tidx}', headword_id=hid, text=text[0] if text else ''))
    return out


def run(con, out_con, headword_ids, phases_for_context):
    from sentence_transformers import SentenceTransformer
    import numpy as np
    model = SentenceTransformer(MODEL_NAME)

    senses = collect_senses(con, headword_ids)
    sense_texts = [s['text'] or s['definition'] or s['sense_id'] for s in senses]
    sense_vecs = model.encode(sense_texts, convert_to_numpy=True, show_progress_bar=False) if sense_texts else []

    ctx_items = []
    for phase in phases_for_context:
        ctx_items += collect_context_items(con, phase)
    ctx_texts = [c['text'] for c in ctx_items]
    ctx_vecs = model.encode(ctx_texts, convert_to_numpy=True, show_progress_bar=False) if ctx_texts else []

    rows = []
    for s, v in zip(senses, sense_vecs):
        rows.append(('sense', s['sense_id'], MODEL_VERSION, _vec_to_blob(v)))
    for c, v in zip(ctx_items, ctx_vecs):
        rows.append(('context', c['ctx_id'], MODEL_VERSION, _vec_to_blob(v)))

    # aggregate embedding: per (headword_id, pos) -- plain mean of that headword's sense vectors,
    # NOT a frequency-weighted summary of polysemy, and NEVER a substitute for individual senses.
    import collections
    by_hw_pos = collections.defaultdict(list)
    for s, v in zip(senses, sense_vecs):
        by_hw_pos[(s['headword_id'], s['pos'])].append(v)
    for (hid, pos), vecs in by_hw_pos.items():
        agg = np.mean(np.stack(vecs), axis=0)
        rows.append(('aggregate', f'{hid}::{pos}', MODEL_VERSION, _vec_to_blob(agg)))

    out_con.executemany('INSERT OR REPLACE INTO embedding_cache_v2 VALUES (?,?,?,?)', rows)
    out_con.commit()

    return {'sense_vectors': len(senses), 'context_vectors': len(ctx_items),
            'aggregate_vectors': len(by_hw_pos), 'distinct_headwords_embedded': len(
                {s['headword_id'] for s in senses})}


if __name__ == '__main__':
    import argparse
    import schema
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600', 'both'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')

    hid_map = {}
    phases = []
    if args.phase in ('pilot_50', 'both'):
        hid_map.update(wordlist.pilot50_spelling_to_hid(con))
        phases.append('pilot_50')
    if args.phase in ('beta_600', 'both'):
        hid_map.update(wordlist.beta600_v2_spelling_to_hid(con))
        phases.append('beta_600')

    rep = run(con, out_con, list(hid_map.values()), phases)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
