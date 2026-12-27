"""Stage 7 section 7: chunk extraction. Two sources, both requiring real occurrence evidence --
blanket-approving all 225,783 Stage5C Expression Pool candidates is explicitly forbidden:

1. kaikki_pool_candidate: a Stage5C kaikki_multiword_entries phrase containing one of our target
   headwords' spellings, CONFIRMED only if it actually occurs >= min_occurrence_for_confirmation
   times (config, default 3) in expression_occurrences across both shards. Phrases with 0 or
   1-2 occurrences stay 'candidate_unconfirmed', not silently dropped nor silently approved.

2. auto_discovered_ngram: 2-5 word contiguous lemma n-grams mined directly from token_analysis,
   scoped to sentences that already contain a target-word occurrence (same cost-scoping
   rationale as collocations.py's adv_verb mining -- any n-gram worth surfacing for a target
   word must appear in a sentence where that word's token occurs). Confirmed under the same
   occurrence threshold. Frequency and learning value are tracked as separate fields, never
   conflated (a frequent n-gram is not automatically a 'useful chunk to learn').
"""
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
POLICY = json.loads((ROOT / 'stage7' / 'config' / 'collocation_policy.json').read_text())['chunk_extraction']
MIN_OCC = POLICY['min_occurrence_for_confirmation']


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _classify_pattern(pos_seq):
    if 'VERB' in pos_seq[:1] and pos_seq[-1] in ('ADP', 'PART'):
        return 'phrasal_verb'
    if pos_seq[0] == 'ADP':
        return 'prep_phrase'
    if pos_seq[0] == 'VERB' or 'VERB' in pos_seq:
        return 'repeated_verb_phrase'
    if all(p in ('NOUN', 'PROPN', 'ADJ') for p in pos_seq):
        return 'noun_phrase'
    return 'grammatical_pattern_ngram'


def kaikki_pool_chunks(con, headword_ids, spelling_by_hid):
    spellings = set(spelling_by_hid.values())
    spelling_lower = {s.casefold() for s in spellings}
    phrases = con.execute(
        'SELECT id, phrase, pos FROM s5b.kaikki_multiword_entries').fetchall()
    relevant = []
    for pid, phrase, pos in phrases:
        toks = phrase.casefold().split(' ')
        hit_spellings = spelling_lower & set(toks)
        if hit_spellings:
            relevant.append((pid, phrase, pos, len(toks), hit_spellings))
    if not relevant:
        return []

    out = []
    for pid, phrase, pos, n, hit_spellings in relevant:
        occ_s6 = con.execute(
            'SELECT sentence_id FROM expression_occurrences WHERE expression_id=?', (pid,)).fetchall()
        occ_s6b = con.execute(
            'SELECT sentence_id FROM s6b.expression_occurrences WHERE expression_id=?', (pid,)).fetchall()
        sentence_ids = {('s6', r[0]) for r in occ_s6} | {('s6b', r[0]) for r in occ_s6b}
        occurrence_count = len(sentence_ids)
        linked_hids = [h for h, s in spelling_by_hid.items() if s.casefold() in hit_spellings]
        rep = next(iter(sentence_ids), (None, None))
        out.append(dict(
            phrase=phrase, ngram_size=n, pattern_type='grammatical_pattern_ngram',
            origin='kaikki_pool_candidate', kaikki_id=pid, linked_hids=linked_hids,
            occurrence_count=occurrence_count, sentence_count=occurrence_count,
            confirmed=int(occurrence_count >= MIN_OCC), rep_shard=rep[0], rep_sid=rep[1],
            surface_variants=[]))
    return out


def auto_discover_ngrams(con, phase, headword_ids, spelling_by_hid, cand_sentences_by_shard):
    discovered = defaultdict(lambda: dict(count=0, sentences=set(), surfaces=set(), pos_seq=None))
    for shard, sids in cand_sentences_by_shard.items():
        if not sids:
            continue
        tbl = 'token_analysis' if shard == 's6' else 's6b.token_analysis'
        ph = ','.join('?' * len(sids))
        rows = con.execute(
            f"SELECT sentence_id, token_index, surface_form, lemma, pos FROM {tbl} "
            f"WHERE sentence_id IN ({ph}) AND pos NOT IN ('PUNCT','SPACE') "
            f"ORDER BY sentence_id, token_index", sids).fetchall()
        by_sent = defaultdict(list)
        for sid, tidx, surf, lemma, pos in rows:
            by_sent[sid].append((tidx, surf, lemma, pos))
        for sid, toks in by_sent.items():
            lemmas = [t[2].casefold() for t in toks]
            pos_tags = [t[3] for t in toks]
            for n in range(2, 6):
                for i in range(len(toks) - n + 1):
                    key = tuple(lemmas[i:i + n])
                    entry = discovered[key]
                    entry['count'] += 1
                    entry['sentences'].add((shard, sid))
                    entry['surfaces'].add(' '.join(toks[i + k][1] for k in range(n)))
                    entry['pos_seq'] = tuple(pos_tags[i:i + n])

    spellings_lower = {s.casefold(): h for h, s in spelling_by_hid.items()}
    out = []
    for key, entry in discovered.items():
        if len(entry['sentences']) < MIN_OCC:
            continue
        hit = [h for tok, h in ((t, spellings_lower.get(t)) for t in key) if h]
        if not hit:
            continue
        rep = next(iter(entry['sentences']))
        out.append(dict(
            phrase=' '.join(key), ngram_size=len(key),
            pattern_type=_classify_pattern(entry['pos_seq']),
            origin='auto_discovered_ngram', kaikki_id=None, linked_hids=list(set(hit)),
            occurrence_count=entry['count'], sentence_count=len(entry['sentences']),
            confirmed=int(len(entry['sentences']) >= MIN_OCC), rep_shard=rep[0], rep_sid=rep[1],
            surface_variants=sorted(entry['surfaces'])[:10]))
    return out


def run(con, out_con, phase, headword_ids, spelling_by_hid):
    # Scope auto-discovery to MMR-selected examples, not the raw candidate pool -- same
    # rationale as collocations.py's adv_verb mining (see comment there): avoids an infeasible
    # full-candidate-pool scan for Beta600's high-frequency contaminated entries while losing no
    # correctness, since any chunk worth surfacing must occur in a sentence containing the word.
    cand_sents = out_con.execute(
        "SELECT DISTINCT c.source_shard, c.sentence_id FROM selected_examples se "
        "JOIN example_candidates c ON c.id = se.candidate_id WHERE se.phase=?",
        (phase,)).fetchall()
    if not cand_sents:
        cand_sents = out_con.execute(
            'SELECT DISTINCT source_shard, sentence_id FROM example_candidates WHERE phase=?',
            (phase,)).fetchall()
    cand_by_shard = defaultdict(list)
    for shard, sid in cand_sents:
        cand_by_shard[shard].append(sid)

    chunks = kaikki_pool_chunks(con, headword_ids, spelling_by_hid)
    chunks += auto_discover_ngrams(con, phase, headword_ids, spelling_by_hid, cand_by_shard)

    rows = []
    for c in chunks:
        rows.append((
            _id('chunk', phase, c['origin'], c['phrase']), phase, c['phrase'], c['ngram_size'],
            c['pattern_type'], c['origin'], c['kaikki_id'],
            json.dumps(c['linked_hids'], ensure_ascii=False), c['occurrence_count'],
            c['sentence_count'], c['confirmed'], MIN_OCC,
            json.dumps(c['surface_variants'], ensure_ascii=False), c['rep_shard'], c['rep_sid']))
    out_con.executemany('INSERT OR IGNORE INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    confirmed = sum(1 for c in chunks if c['confirmed'])
    return {'phase': phase, 'total_chunk_candidates': len(chunks), 'confirmed': confirmed,
            'kaikki_pool_candidates_checked': sum(1 for c in chunks if c['origin'] == 'kaikki_pool_candidate'),
            'auto_discovered': sum(1 for c in chunks if c['origin'] == 'auto_discovered_ngram')}


if __name__ == '__main__':
    import argparse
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
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords WHERE id IN (%s)'
                                        % ','.join('?' * len(hids)), hids))
    spelling_by_hid = {v: k for k, v in spelling_to_hid.items()}
    rep = run(con, out_con, args.phase, hids, spelling_by_hid)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
