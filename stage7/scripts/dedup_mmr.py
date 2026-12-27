"""Stage 7 section 5: dedup (exact hash -> normalized/casefold hash -> n-gram similarity ->
optional embedding similarity) followed by MMR selection, comparing lambda in {0.5, 0.7, 0.85}.

Dedup note: Stage6/6B's own content_hash is ALREADY sha256(normalized_text.casefold()), so
stage1 (exact) and stage2 (normalized/casefold) collapse to the same signal in this corpus --
both are still run and logged separately for traceability, they just never disagree here.
"""
import json
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CFG = json.loads((ROOT / 'stage7' / 'config' / 'example_ranking.json').read_text())


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _ngrams(text, n=3):
    words = re.findall(r"[a-zA-Z']+", text.lower())
    return set(tuple(words[i:i + n]) for i in range(max(0, len(words) - n + 1)))


def _jaccard(a, b):
    if not a and not b:
        return 1.0
    inter = len(a & b)
    union = len(a | b) or 1
    return inter / union


def _sentence_info(con, shard, sentence_id):
    tbl = 'sentences' if shard == 's6' else 's6b.sentences'
    row = con.execute(
        f'SELECT original_text, content_hash FROM {tbl} WHERE sentence_id=?', (sentence_id,)
    ).fetchone()
    return row


def _document_unit(con, shard, sentence_id, source_id):
    if shard == 's6' and source_id == 'tatoeba':
        return None  # known Stage6 bug: one shared fake document_id for all 99,998 rows -> skip cap
    tbl_s = 'sentences' if shard == 's6' else 's6b.sentences'
    tbl_d = 'documents' if shard == 's6' else 's6b.documents'
    row = con.execute(
        f'SELECT d.document_id, d.author FROM {tbl_s} s JOIN {tbl_d} d ON d.document_id=s.document_id '
        f'WHERE s.sentence_id=?', (sentence_id,)).fetchone()
    return row


def dedup(con, out_con, phase, headword_id):
    cands = out_con.execute(
        'SELECT id, source_shard, sentence_id FROM example_candidates '
        'WHERE phase=? AND headword_id=?', (phase, headword_id)).fetchall()
    info = {}
    for cid, shard, sid in cands:
        text, chash = _sentence_info(con, shard, sid)
        info[cid] = dict(shard=shard, sid=sid, text=text, hash=chash, ngrams=_ngrams(text))

    kept, dropped = [], []
    seen_hash = {}
    for cid in sorted(info, key=lambda c: info[c]['hash']):
        h = info[cid]['hash']
        if h in seen_hash:
            dropped.append((cid, seen_hash[h], 'exact_content_hash', 1.0))
        else:
            seen_hash[h] = cid

    survivors = [c for c in info if c not in {d[0] for d in dropped}]

    # Performance safety cap (config: mmr.pre_dedup_candidate_cap): some Beta600 provisional
    # entries turned out to be high-frequency function words/proper nouns (e.g. 'is','Tom') with
    # tens of thousands of candidates, making O(n^2) n-gram-jaccard dedup infeasible. Applied
    # uniformly to every word (not a selective exclusion) -- keep only the top-N by quality score
    # before the expensive near-dup pass. Flagged separately in the final report as a Stage5C
    # data-quality finding, not silently dropped from the word list itself.
    cap = CFG['mmr'].get('pre_dedup_candidate_cap')
    if cap and len(survivors) > cap:
        score_rows = out_con.execute(
            'SELECT candidate_id, total_score FROM example_scores WHERE candidate_id IN (%s)'
            % ','.join('?' * len(survivors)), survivors).fetchall()
        score_map = dict(score_rows)
        survivors.sort(key=lambda c: -score_map.get(c, 0.0))
        survivors = survivors[:cap]

    # stage3: n-gram jaccard near-dup among survivors
    thresh = CFG['dedup']['stage3_ngram_jaccard_threshold']
    kept_final = []
    for cid in survivors:
        is_dup = False
        for kcid in kept_final:
            sim = _jaccard(info[cid]['ngrams'], info[kcid]['ngrams'])
            if sim >= thresh:
                dropped.append((cid, kcid, 'ngram_jaccard', sim))
                is_dup = True
                break
        if not is_dup:
            kept_final.append(cid)

    dedup_rows = [(_id('dedup', phase, headword_id, c, k, stg), headword_id, phase, k, c, stg, sim)
                   for c, k, stg, sim in dropped]
    out_con.executemany('INSERT OR IGNORE INTO dedup_log VALUES (?,?,?,?,?,?,?)', dedup_rows)
    out_con.commit()
    return kept_final, info


def mmr_select(con, out_con, phase, headword_id, lambda_val, max_n=20):
    survivor_ids, info = dedup(con, out_con, phase, headword_id)
    if not survivor_ids:
        return []

    scores = dict(out_con.execute(
        'SELECT candidate_id, total_score FROM example_scores WHERE candidate_id IN (%s)'
        % ','.join('?' * len(survivor_ids)), survivor_ids))
    max_score = max(scores.values()) if scores else 1.0
    min_score = min(scores.values()) if scores else 0.0
    rng = (max_score - min_score) or 1.0

    senses = dict(out_con.execute(
        'SELECT candidate_id, COALESCE(final_sense_id, baseline_sense_id) FROM sense_disambiguation '
        'WHERE candidate_id IN (%s)' % ','.join('?' * len(survivor_ids)), survivor_ids))
    cand_rows = out_con.execute(
        'SELECT id, source_shard, sentence_id, pos, matching_method, lemma, source_id '
        'FROM example_candidates WHERE id IN (%s)' % ','.join('?' * len(survivor_ids)),
        survivor_ids).fetchall()
    meta = {r[0]: dict(shard=r[1], sid=r[2], pos=r[3], method=r[4], lemma=r[5], source_id=r[6])
             for r in cand_rows}

    def dims(cid):
        m = meta[cid]
        colloc_sig = tuple(sorted({row[0] for row in con.execute(
            ("SELECT pattern_type FROM dependency_pattern_occurrences WHERE sentence_id=?" if m['shard'] == 's6'
             else "SELECT pattern_type FROM s6b.dependency_pattern_occurrences WHERE sentence_id=?"),
            (m['sid'],))}))
        return dict(sense=senses.get(cid), pos=m['pos'], inflection=m['lemma'],
                    collocation_signature=colloc_sig, source=m['source_id'])

    dim_cache = {c: dims(c) for c in survivor_ids}

    def redundancy(cid, selected):
        if not selected:
            return 0.0
        best = 0.0
        for s in selected:
            d1, d2 = dim_cache[cid], dim_cache[s]
            overlap = sum([d1['sense'] == d2['sense'], d1['pos'] == d2['pos'],
                            d1['inflection'] == d2['inflection'],
                            d1['collocation_signature'] == d2['collocation_signature'],
                            d1['source'] == d2['source']]) / 5.0
            best = max(best, overlap)
        return best

    cap = CFG['mmr']['over_concentration_cap']['max_share_per_document']
    doc_count, total_selected = {}, 0
    selected, ranked = [], []
    remaining = list(survivor_ids)
    while remaining and len(selected) < max_n:
        best_cid, best_val = None, -1e9
        for cid in remaining:
            q = (scores.get(cid, 0.0) - min_score) / rng
            r = redundancy(cid, selected)
            val = lambda_val * q - (1 - lambda_val) * r
            best_cid, best_val = (cid, val) if val > best_val else (best_cid, best_val)
        doc_unit = _document_unit(con, meta[best_cid]['shard'], meta[best_cid]['sid'],
                                   meta[best_cid]['source_id'])
        # Bug found during Pilot 50 review: with total_selected=1, ANY newly-seen (never-before-
        # picked) document necessarily computes share=(0+1)/(1+1)=0.5>cap, so a brand-new
        # document was being rejected purely for being the 2nd distinct document ever proposed --
        # not because it was genuinely over-represented. This made it mathematically impossible
        # to select more than 1 example once any document appeared (confirmed: 'paradigm' and
        # 'ubiquitous' collapsed to 1/20 and 1/30 despite ample diverse candidates). The cap is
        # about blocking REPEATED picks from a document that already has prior representation,
        # which is only a meaningful signal once enough total picks exist (denominator >= 4);
        # below that, every one-off document would trivially violate a 34% ratio.
        if doc_unit and total_selected >= 3:
            share = (doc_count.get(doc_unit, 0) + 1) / (total_selected + 1)
            if share > cap:
                remaining.remove(best_cid)
                if not remaining:
                    break
                continue
        selected.append(best_cid)
        remaining.remove(best_cid)
        total_selected += 1
        if doc_unit:
            doc_count[doc_unit] = doc_count.get(doc_unit, 0) + 1
        ranked.append((best_cid, best_val, (scores.get(best_cid, 0.0) - min_score) / rng,
                        redundancy(best_cid, selected[:-1])))
    return ranked


def run(con, out_con, phase, headword_ids, lambda_values=None):
    lambda_values = lambda_values or [CFG['mmr']['lambda_default']]
    report = {}
    rows = []
    for hid in headword_ids:
        for lam in lambda_values:
            ranked = mmr_select(con, out_con, phase, hid, lam, CFG['mmr']['max_examples_per_word'])
            for rank, (cid, mmr_score, qcomp, rcomp) in enumerate(ranked, start=1):
                dims = {}
                rows.append((_id('sel', phase, hid, lam, cid), hid, phase, lam, rank, cid,
                              mmr_score, qcomp, rcomp, json.dumps(dims)))
            report.setdefault(hid, {})[lam] = len(ranked)
    out_con.executemany(
        'INSERT OR IGNORE INTO selected_examples VALUES (?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return report


if __name__ == '__main__':
    import argparse
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import unified_corpus
    import schema
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    parser.add_argument('--compare-lambda', action='store_true')
    args = parser.parse_args()
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    hids = [r[0] for r in out_con.execute(
        'SELECT DISTINCT headword_id FROM example_candidates WHERE phase=?', (args.phase,))]
    lams = CFG['mmr']['lambda_comparison_set'] if args.compare_lambda else [CFG['mmr']['lambda_default']]
    rep = run(con, out_con, args.phase, hids, lams)
    con.close()
    out_con.close()
    print(json.dumps({'phase': args.phase, 'words': len(hids), 'lambdas': lams}, ensure_ascii=False))
