"""Stage 7 section 4: word-sense disambiguation. Baseline (Lesk-style overlap, no ML deps) is
always run. Enhanced (local sentence-embedding) is compared against Baseline on Pilot 50 only,
per spec, before any decision to use it more broadly. Vector similarity is NEVER treated as a
confirmed probability -- a sense is 'confirmed' only when enhanced_margin exceeds the configured
threshold AND POS agrees with the baseline pick; otherwise the candidate goes to
'sense_candidates' (ambiguous, multiple live options) or 'review_required' (no signal strong
enough / conflicting baseline vs enhanced pick).
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CFG = json.loads((ROOT / 'stage7' / 'config' / 'example_ranking.json').read_text())['sense_disambiguation']

STOPWORDS = {'a', 'an', 'the', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'was',
             'were', 'be', 'been', 'this', 'that', 'it', 'as', 'by', 'with', 'at', 'from'}
UNIVERSAL_TO_STANDARD = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                          'ADJ': 'adjective', 'ADV': 'adverb'}


def _tokenize(text):
    return [w for w in re.findall(r"[a-zA-Z']+", (text or '').lower()) if w not in STOPWORDS]


def load_senses(con, headword_id):
    rows = con.execute(
        'SELECT id, standardized_pos, definition, synonyms_json, examples_json '
        'FROM s5b.headword_dictionary_senses_v2 WHERE headword_id = ? AND register_tags_suppressed=0',
        (headword_id,)).fetchall()
    senses = []
    for sid, pos, definition, syn_json, ex_json in rows:
        words = set(_tokenize(definition))
        for s in json.loads(syn_json or '[]'):
            words |= set(_tokenize(s))
        example_text = ' '.join(json.loads(ex_json or '[]'))
        words |= set(_tokenize(example_text))
        senses.append(dict(sense_id=sid, pos=pos, words=words, example_text=example_text,
                            definition=definition))
    return senses


def context_window(con, shard, sentence_id, token_index, radius=6):
    tbl = 'token_analysis' if shard == 's6' else 's6b.token_analysis'
    rows = con.execute(
        f'SELECT token_index, lemma FROM {tbl} WHERE sentence_id = ? ORDER BY token_index',
        (sentence_id,)).fetchall()
    lemmas = [l for i, l in rows if abs(i - token_index) <= radius and i != token_index]
    return [l.lower() for l in lemmas if l.lower() not in STOPWORDS]


def baseline_pick(con, shard, sentence_id, token_index, cand_pos, senses):
    if not senses:
        return None, 0.0, None, 0.0
    ctx = set(context_window(con, shard, sentence_id, token_index))
    std_pos = UNIVERSAL_TO_STANDARD.get(cand_pos)
    w = CFG['baseline']
    scored = []
    for s in senses:
        pos_match = 1.0 if s['pos'] == std_pos else 0.0
        overlap = len(ctx & s['words']) / max(1, len(s['words'] | ctx))
        score = (w['pos_match_weight'] * pos_match + w['definition_overlap_weight'] * overlap +
                 w['dictionary_example_similarity_weight'] * overlap +
                 w['collocation_match_weight'] * overlap)
        scored.append((s['sense_id'], score))
    scored.sort(key=lambda x: -x[1])
    top = scored[0]
    runner = scored[1] if len(scored) > 1 else (None, 0.0)
    return top[0], top[1], runner[0], runner[1]


class EmbeddingEngine:
    def __init__(self):
        from sentence_transformers import SentenceTransformer
        self.model = SentenceTransformer(CFG['enhanced']['model'])
        self.version = CFG['enhanced']['model'] + '@' + str(CFG['enhanced']['embedding_dim'])

    def encode(self, texts):
        return self.model.encode(texts, convert_to_numpy=True, show_progress_bar=False)


def enhanced_pick(engine, sentence_text, cand_pos, senses):
    import numpy as np
    if not senses:
        return None, 0.0, None, 0.0, None
    sense_texts = [f"{s['definition']} {s['example_text']}".strip() for s in senses]
    vecs = engine.encode([sentence_text] + sense_texts)
    sent_vec, sense_vecs = vecs[0], vecs[1:]

    def cos(a, b):
        return float(a @ b / ((a @ a) ** 0.5 * (b @ b) ** 0.5 + 1e-9))

    sims = [(senses[i]['sense_id'], senses[i]['pos'], cos(sent_vec, sense_vecs[i]))
            for i in range(len(senses))]
    sims.sort(key=lambda x: -x[2])
    top_id, top_pos, top_sim = sims[0]
    runner_id, _, runner_sim = sims[1] if len(sims) > 1 else (None, None, 0.0)
    std_pos = UNIVERSAL_TO_STANDARD.get(cand_pos)
    pos_agree = (top_pos == std_pos)
    return top_id, top_sim, runner_id, runner_sim, pos_agree


def decide_final(baseline_top, enhanced_top, enhanced_margin, pos_agree, tier_used):
    if enhanced_top is None:
        if baseline_top is None:
            return None, 'no_sense_inventory'
        return baseline_top, 'review_required'
    min_margin = CFG['enhanced']['min_margin_for_confident_pick']
    if enhanced_margin >= min_margin and pos_agree and enhanced_top == baseline_top:
        return enhanced_top, 'confirmed'
    if enhanced_top == baseline_top:
        return enhanced_top, 'sense_candidates'
    return None, 'review_required'


def run(con, out_con, phase, use_enhanced=True):
    import time
    cands = out_con.execute(
        'SELECT id, headword_id, source_shard, sentence_id, token_index, pos '
        'FROM example_candidates WHERE phase = ?', (phase,)).fetchall()
    sense_cache = {}
    for _, hid, _, _, _, _ in cands:
        if hid not in sense_cache:
            sense_cache[hid] = load_senses(con, hid)

    engine = EmbeddingEngine() if use_enhanced else None
    sense_vec_cache = {}
    sent_text_cache = {}

    if use_enhanced:
        t0 = time.time()
        # batch-encode all distinct sense texts once per headword
        all_sense_texts, sense_index = [], []
        for hid, senses in sense_cache.items():
            for s in senses:
                sense_index.append((hid, s['sense_id']))
                all_sense_texts.append(f"{s['definition']} {s['example_text']}".strip())
        if all_sense_texts:
            vecs = engine.encode(all_sense_texts)
            for (hid, sid), v in zip(sense_index, vecs):
                sense_vec_cache[(hid, sid)] = v

        # batch-encode all distinct sentences needed (NOT full corpus -- only these candidates)
        needed = {}
        for cid, hid, shard, sid, tok_idx, pos in cands:
            needed[(shard, sid)] = None
        for shard, sid in needed:
            tbl = 'sentences' if shard == 's6' else 's6b.sentences'
            text = con.execute(f'SELECT original_text FROM {tbl} WHERE sentence_id=?', (sid,)).fetchone()[0]
            sent_text_cache[(shard, sid)] = text
        keys = list(sent_text_cache.keys())
        texts = [sent_text_cache[k] for k in keys]
        sent_vecs = engine.encode(texts) if texts else []
        sent_vec_cache = {k: v for k, v in zip(keys, sent_vecs)}
        encode_elapsed = time.time() - t0
    else:
        sent_vec_cache = {}
        encode_elapsed = 0.0

    def cos(a, b):
        return float(a @ b / ((a @ a) ** 0.5 * (b @ b) ** 0.5 + 1e-9))

    rows = []
    for cid, hid, shard, sid, tok_idx, pos in cands:
        senses = sense_cache[hid]
        b_top, b_score, b_runner, b_runner_score = baseline_pick(con, shard, sid, tok_idx, pos, senses)

        e_top = e_sim = e_runner = e_runner_sim = margin = pos_agree = None
        tier = 'baseline_only'
        if use_enhanced and senses:
            sent_v = sent_vec_cache[(shard, sid)]
            sims = [(s['sense_id'], s['pos'], cos(sent_v, sense_vec_cache[(hid, s['sense_id'])]))
                    for s in senses]
            sims.sort(key=lambda x: -x[2])
            e_top, top_pos, e_sim = sims[0]
            e_runner, _, e_runner_sim = sims[1] if len(sims) > 1 else (None, None, 0.0)
            std_pos = UNIVERSAL_TO_STANDARD.get(pos)
            pos_agree = (top_pos == std_pos)
            margin = e_sim - e_runner_sim
            tier = 'baseline_and_enhanced'

        final_sense, status = decide_final(b_top, e_top, margin or 0.0, bool(pos_agree), tier)
        rows.append((cid, b_top, b_score, b_runner, b_runner_score, e_top, e_sim, e_runner,
                      e_runner_sim, margin, int(bool(pos_agree)) if pos_agree is not None else None,
                      final_sense, status, tier))
    out_con.executemany(
        'INSERT OR REPLACE INTO sense_disambiguation VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'phase': phase, 'disambiguated': len(rows), 'enhanced_used': use_enhanced,
            'encode_elapsed_sec': round(encode_elapsed, 2),
            'distinct_sentences_encoded': len(sent_vec_cache) if use_enhanced else 0,
            'distinct_senses_encoded': len(sense_vec_cache) if use_enhanced else 0}


if __name__ == '__main__':
    import argparse
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    parser.add_argument('--no-enhanced', action='store_true')
    args = parser.parse_args()
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    rep = run(con, out_con, args.phase, use_enhanced=not args.no_enhanced)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
