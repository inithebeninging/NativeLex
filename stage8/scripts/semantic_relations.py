"""Stage 8 section 3: semantic relation candidates. WordNet direct relations (synset_relations,
antonyms_json, synonyms_json) are kept separate from embedding-estimated relations (provenance
field) -- embedding similarity is NEVER auto-promoted to 'synonym'. Search scope is expanded
1-hop beyond Pilot50/Beta600 into the full Core Pool by following each sense's own WordNet
relations to whatever headword holds the target synset, per relation_policy.json.
"""
import hashlib
import json

import numpy as np

import connect
import wordlist

CFG = connect.REL_CFG
REL_MAP = CFG['wordnet_relation_type_mapping']
MODEL_VERSION = connect.REL_CFG['embedding_model']['model'] + '@' + str(connect.REL_CFG['embedding_model']['embedding_dim'])
SIM_THRESH = CFG['embedding_estimated_relation']['cosine_threshold_contextually_similar']
NEAR_SYN_THRESH = CFG['embedding_estimated_relation']['cosine_threshold_near_synonym_candidate']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def wordnet_direct_relations(con, headword_ids):
    """1-hop expansion: for each in-scope sense's synset, find ALL headwords (anywhere in Core
    Pool) that hold a related synset -- not limited to Pilot50/Beta600."""
    ph = ','.join('?' * len(headword_ids))
    own_senses = con.execute(
        f"SELECT headword_id, id, synset_id, standardized_pos, synonyms_json, antonyms_json FROM "
        f"s5b.headword_dictionary_senses_v2 WHERE headword_id IN ({ph}) AND register_tags_suppressed=0 "
        f"AND match_method='exact_lemma'", headword_ids).fetchall()

    rows = []
    for hid, sid, synset_id, pos, syn_json, ant_json in own_senses:
        # synonym (literal WordNet synset co-members)
        for syn_word in json.loads(syn_json or '[]'):
            target = con.execute(
                "SELECT headword_id, id FROM s5b.headword_dictionary_senses_v2 "
                "WHERE wn_lemma=? AND synset_id=? AND register_tags_suppressed=0 LIMIT 1",
                (syn_word, synset_id)).fetchone()
            if target and target[0] != hid:
                rows.append((hid, target[0], sid, target[1], pos, pos, 'synonym',
                              None, f'동일 synset({synset_id}) 구성원', 'wordnet_direct', 'high', 'direct_relation'))
        # antonym (literal antonym word, may be different synset/POS)
        for ant_word in json.loads(ant_json or '[]'):
            target = con.execute(
                "SELECT headword_id, id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
                "WHERE wn_lemma=? AND register_tags_suppressed=0 LIMIT 1", (ant_word,)).fetchone()
            if target and target[0] != hid:
                rows.append((hid, target[0], sid, target[1], pos, target[2], 'antonym',
                              None, f'WordNet 직접 antonym 등재: {ant_word}', 'wordnet_direct', 'high', 'direct_relation'))
        # hypernym/hyponym/similar/also/entails/causes/mero/holo/attribute via synset_relations
        for rel_type, target_synset in con.execute(
                'SELECT rel_type, target_synset_id FROM s5b.wn_synset_relations WHERE synset_id=?', (synset_id,)):
            mapped = REL_MAP.get(rel_type)
            if not mapped:
                continue
            targets = con.execute(
                "SELECT headword_id, id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
                "WHERE synset_id=? AND register_tags_suppressed=0", (target_synset,)).fetchall()
            for t_hid, t_sid, t_pos in targets:
                if t_hid == hid:
                    continue
                rows.append((hid, t_hid, sid, t_sid, pos, t_pos, mapped, None,
                              f'WordNet {rel_type} ({synset_id}->{target_synset})', 'wordnet_direct',
                              'high', 'direct_relation'))
    return rows


def embedding_estimated_relations(out_con, headword_ids):
    rows = out_con.execute(
        "SELECT ref_id, vector_blob FROM embedding_cache_v2 WHERE source_type='sense' AND model_version=?",
        (MODEL_VERSION,)).fetchall()
    if not rows:
        return []
    sense_ids = [r[0] for r in rows]
    vecs = np.stack([np.frombuffer(r[1], dtype='float32') for r in rows])
    norm = vecs / (np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-9)
    sims = norm @ norm.T

    sense_meta = {}
    con = connect.connect()
    for sid in sense_ids:
        if sid.startswith('wn::'):
            row = con.execute('SELECT headword_id, standardized_pos FROM s5b.headword_dictionary_senses_v2 WHERE id=?',
                               (sid[4:],)).fetchone()
        else:
            row = con.execute(
                "SELECT hm.headword_id, e.pos FROM s5b.kaikki_senses ks "
                "JOIN s5b.kaikki_entries e ON e.id=ks.kaikki_entry_id "
                "JOIN s5b.headword_kaikki_matches hm ON hm.kaikki_entry_id=e.id "
                "WHERE ks.id=? LIMIT 1", (sid[8:],)).fetchone()
        sense_meta[sid] = row
    con.close()

    out = []
    n = len(sense_ids)
    for i in range(n):
        meta_i = sense_meta.get(sense_ids[i])
        if not meta_i:
            continue
        for j in range(i + 1, n):
            sim = float(sims[i, j])
            if sim < SIM_THRESH:
                continue
            meta_j = sense_meta.get(sense_ids[j])
            if not meta_j or meta_i[0] == meta_j[0]:
                continue
            rel_type = 'near_synonym' if sim >= NEAR_SYN_THRESH else 'contextually_similar'
            out.append((meta_i[0], meta_j[0], sense_ids[i], sense_ids[j], meta_i[1], meta_j[1],
                        rel_type, sim, f'임베딩 코사인유사도={sim:.3f}', 'embedding_estimated',
                        'embedding_estimated', 'candidate_relation'))
    return out


def run(con, out_con, headword_ids):
    wn_rows = wordnet_direct_relations(con, headword_ids)
    emb_rows = embedding_estimated_relations(out_con, headword_ids)
    all_rows = wn_rows + emb_rows
    db_rows = [(_id('rel', *[str(x) for x in r[:7]]),) + r for r in all_rows]
    out_con.executemany('INSERT OR IGNORE INTO semantic_relations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()
    import collections
    by_type = collections.Counter(r[6] for r in all_rows)
    by_prov = collections.Counter(r[10] for r in all_rows)
    expanded_targets = {r[1] for r in wn_rows} - set(headword_ids)
    return {'total_relations': len(all_rows), 'by_relation_type': dict(by_type),
            'by_provenance': dict(by_prov), 'core_pool_expansion_new_headwords': len(expanded_targets)}


if __name__ == '__main__':
    import argparse
    import schema
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', choices=['pilot_50', 'beta_600'], default='pilot_50')
    args = parser.parse_args()
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    hid_map = (wordlist.pilot50_spelling_to_hid(con) if args.phase == 'pilot_50'
               else wordlist.beta600_v2_spelling_to_hid(con))
    rep = run(con, out_con, list(hid_map.values()))
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
