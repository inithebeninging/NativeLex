"""Stage 7 section 8 (data only -- no question engine/UI): for every finally-selected example,
link together everything a future dynamic question generator would need: token index, original
AND normalized char spans (normalized span only exists where Stage6B's offset_map_json does --
Stage6's own sentences have no normalized_text/offset_map, so that field is left NULL and
reported as unmeasured rather than guessed), inflection kind, POS, sense candidates, collocation
span, chunk span, and multi-span support for discontinuous expressions (e.g. separable phrasal
verbs: 'bear THIS out'). Blank-answer questions are always flagged
alternative_answer_possible=1 -- we never assume the original word is the only correct answer.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _normalized_span(con, shard, sentence_id, char_start, char_end):
    """offset_map_json (stage6b/scripts/normalize.py) is a flat list where offset_map[i] =
    the ORIGINAL-text char index for normalized-text position i (normalized -> original, by
    construction monotonically non-decreasing). To answer an original->normalized span query we
    invert via binary search (bisect_left) rather than assuming a reverse map exists."""
    if shard != 's6b':
        return None, None
    row = con.execute('SELECT offset_map_json FROM s6b.sentences WHERE sentence_id=?',
                       (sentence_id,)).fetchone()
    if not row or not row[0]:
        return None, None
    try:
        offset_map = json.loads(row[0])
    except (TypeError, ValueError):
        return None, None
    if not isinstance(offset_map, list) or not offset_map:
        return None, None
    import bisect
    ns = bisect.bisect_left(offset_map, char_start)
    ne = bisect.bisect_left(offset_map, char_end)
    if ns >= len(offset_map) and ne >= len(offset_map):
        return None, None
    return ns, ne


def _inflection_kind(con, headword_id, surface, lemma):
    row = con.execute(
        'SELECT is_inflected_surface_form, inflection_kinds_json FROM stage5c.inflection_v2 '
        'WHERE headword_id=?', (headword_id,)).fetchone()
    if row and row[0]:
        return row[1]
    return 'base_form' if surface.casefold() == lemma.casefold() else 'surface_differs_from_lemma_unclassified'


def _collocation_span(con, shard, sentence_id, token_index):
    tbl = 'dependency_pattern_occurrences' if shard == 's6' else 's6b.dependency_pattern_occurrences'
    rows = con.execute(
        f'SELECT pattern_type, head_token_index, dependent_token_index FROM {tbl} '
        f'WHERE sentence_id=? AND (head_token_index=? OR dependent_token_index=?)',
        (sentence_id, token_index, token_index)).fetchall()
    spans, multi = [], []
    for ptype, h_idx, d_idx in rows:
        spans.append({'pattern_type': ptype, 'head_token_index': h_idx,
                       'dependent_token_index': d_idx})
        if abs(h_idx - d_idx) > 1:
            multi.append({'pattern_type': ptype, 'spans': [h_idx, d_idx],
                          'reason': 'discontinuous_dependency_e.g._separable_phrasal_verb'})
    return spans, multi


def _chunk_span(out_con, shard, sentence_id, token_index, con):
    tbl = 'token_analysis' if shard == 's6' else 's6b.token_analysis'
    toks = con.execute(f'SELECT token_index, lemma FROM {tbl} WHERE sentence_id=? ORDER BY token_index',
                        (sentence_id,)).fetchall()
    lemmas_by_idx = dict(toks)
    idx_list = sorted(lemmas_by_idx)
    pos_in_list = idx_list.index(token_index) if token_index in idx_list else None
    if pos_in_list is None:
        return []
    hits = []
    for n in range(2, 6):
        for start in range(max(0, pos_in_list - n + 1), min(pos_in_list + 1, len(idx_list) - n + 1)):
            window = idx_list[start:start + n]
            if token_index not in window:
                continue
            phrase = ' '.join(lemmas_by_idx[i].casefold() for i in window)
            row = out_con.execute(
                'SELECT id, confirmed FROM chunks WHERE phrase=? LIMIT 1', (phrase,)).fetchone()
            if row:
                hits.append({'chunk_id': row[0], 'confirmed': bool(row[1]),
                              'token_span': [window[0], window[-1]]})
    return hits


def run(con, out_con, phase, mmr_lambda):
    examples = out_con.execute(
        'SELECT se.id, se.candidate_id, c.headword_id, c.source_shard, c.sentence_id, '
        'c.token_index, c.original_surface, c.lemma, c.pos, c.char_start, c.char_end, '
        'sd.final_sense_id, sd.final_status, sd.candidate_id as sd_cid, '
        'ec_sense.candidate_sense_ids_json '
        'FROM selected_examples se '
        'JOIN example_candidates c ON c.id = se.candidate_id '
        'LEFT JOIN sense_disambiguation sd ON sd.candidate_id = se.candidate_id '
        'LEFT JOIN example_candidates ec_sense ON ec_sense.id = se.candidate_id '
        'WHERE se.phase=? AND se.mmr_lambda=?', (phase, mmr_lambda)).fetchall()

    rows = []
    for (sel_id, cand_id, hid, shard, sid, tok_idx, surface, lemma, pos, cstart, cend,
         final_sense, final_status, _sd_cid, cand_sense_json) in examples:
        ns, ne = _normalized_span(con, shard, sid, cstart, cend)
        inflection_kind = _inflection_kind(con, hid, surface, lemma)
        colloc_spans, multi_spans = _collocation_span(con, shard, sid, tok_idx)
        chunk_spans = _chunk_span(out_con, shard, sid, tok_idx, con)

        sense_candidates = [final_sense] if final_sense else json.loads(cand_sense_json or 'null') or []
        blank_types = ['word_blank', 'sentence_reassembly', 'listening_dictation']
        if inflection_kind not in ('base_form',):
            blank_types.append('inflection_blank')
        if colloc_spans:
            blank_types.append('collocation_blank')
        if chunk_spans:
            blank_types.append('chunk_blank')
        if final_status == 'confirmed':
            blank_types.append('context_meaning_choice')

        rows.append((
            _id('qprep', sel_id), sel_id, tok_idx, cstart, cend, ns, ne,
            inflection_kind, pos, json.dumps(sense_candidates, ensure_ascii=False),
            json.dumps(colloc_spans, ensure_ascii=False), json.dumps(chunk_spans, ensure_ascii=False),
            json.dumps(multi_spans, ensure_ascii=False), 1, json.dumps(blank_types, ensure_ascii=False)))
    out_con.executemany(
        'INSERT OR IGNORE INTO question_prep VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'phase': phase, 'mmr_lambda': mmr_lambda, 'question_prep_rows': len(rows)}


if __name__ == '__main__':
    import argparse
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    parser.add_argument('--mmr-lambda', type=float, default=0.7)
    args = parser.parse_args()
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    rep = run(con, out_con, args.phase, args.mmr_lambda)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
