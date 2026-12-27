"""Stage 10 section 2: fills the Stage7->Stage7B Beta600 content gap for exactly the 471 words
that never went through Stage7's example/collocation/chunk pipeline (Stage7 ran before Stage7B
corrected the word list). Reuses Stage7's own modules as a library -- writes ONLY into Stage10's
own DB (schema copied from stage7/scripts/schema.py), never into stage7/output/stage7.sqlite.
No corpus re-analysis or re-embedding beyond what Stage7's existing pipeline already does for
these specific 471 words (same bounded-scope philosophy as every prior stage).
"""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
import schema as s10schema  # stage10's own copy -- must import BEFORE stage7/scripts is added to
# sys.path, otherwise 'import schema' elsewhere would resolve to stage7's same-named module.
sys.path.insert(0, str(ROOT / 'stage7' / 'scripts'))

GAP_PHASE = 'beta_600_gap_fill'


def compute_gap(con9):
    con9.execute("ATTACH DATABASE 'file:%s?mode=ro' AS s7b" % (ROOT / 'stage7b' / 'output' / 'stage7b.sqlite'))
    beta = dict(con9.execute(
        "SELECT spelling, headword_id FROM s7b.beta600_v2 WHERE selection_method='diversity_aware'"))
    have = {r[0] for r in con9.execute('SELECT DISTINCT headword_id FROM selected_examples_public')}
    gap = {s: h for s, h in beta.items() if h not in have}
    return gap, beta


def run(out_db_path):
    import sqlite3
    import unified_corpus
    import candidate_search
    import quality_score
    import sense_disambig
    import dedup_mmr
    import collocations as colloc_mod
    import chunks as chunks_mod
    import question_prep

    con9ro = sqlite3.connect(f'file:{ROOT / "stage9" / "output" / "stage9.sqlite"}?mode=ro', uri=True)
    gap, beta_all = compute_gap(con9ro)
    con9ro.close()

    con = unified_corpus.connect()  # ATTACHes s6b/s5b/s5c onto stage6 (read-only)
    out_con = s10schema.init_db(out_db_path)  # Stage10's OWN db, Stage7 schema reused, not stage7.sqlite

    timings = {}
    t0 = time.time()
    r1 = candidate_search.run(con, out_con, GAP_PHASE, gap)
    timings['candidate_search'] = round(time.time() - t0, 2)

    t0 = time.time()
    r2 = quality_score.run(con, out_con, GAP_PHASE)
    timings['quality_score'] = round(time.time() - t0, 2)

    t0 = time.time()
    r3 = sense_disambig.run(con, out_con, GAP_PHASE, use_enhanced=True)
    timings['sense_disambig'] = round(time.time() - t0, 2)

    t0 = time.time()
    r4 = dedup_mmr.run(con, out_con, GAP_PHASE, list(gap.values()), [0.7])
    timings['dedup_mmr'] = round(time.time() - t0, 2)

    t0 = time.time()
    spelling_to_hid_all = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    r5 = colloc_mod.run(con, out_con, GAP_PHASE, list(gap.values()), spelling_to_hid_all)
    timings['collocations'] = round(time.time() - t0, 2)

    t0 = time.time()
    spelling_by_hid = {v: k for k, v in gap.items()}
    r6 = chunks_mod.run(con, out_con, GAP_PHASE, list(gap.values()), spelling_by_hid)
    timings['chunks'] = round(time.time() - t0, 2)

    t0 = time.time()
    r7 = question_prep.run(con, out_con, GAP_PHASE, 0.7)
    timings['question_prep'] = round(time.time() - t0, 2)

    con.close()
    out_con.close()
    return {'gap_word_count': len(gap), 'beta600_total': len(beta_all), 'steps': {
        'candidate_search': r1, 'quality_score': r2, 'sense_disambig': r3, 'dedup_mmr': r4,
        'collocations': r5, 'chunks': r6, 'question_prep': r7}, 'timings_sec': timings,
        'total_sec': round(sum(timings.values()), 2)}




def public_profile(out_db_path):
    """Same public-rights-first MMR re-selection method as Stage9's example_integration.py,
    applied to the gap-filled candidates. Writes selected_examples_public into stage10's own db."""
    import sqlite3
    con = sqlite3.connect(out_db_path)
    con.execute("""
        CREATE TABLE IF NOT EXISTS selected_examples_public (
          id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, rank INTEGER NOT NULL,
          source_shard TEXT NOT NULL, sentence_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
          method TEXT NOT NULL
        )
    """)
    cand = con.execute("""
        SELECT c.id, c.headword_id, s.total_score, sd.final_sense_id, sd.baseline_sense_id,
               c.pos, c.source_id, c.source_shard, c.sentence_id
        FROM example_candidates c
        JOIN example_scores s ON s.candidate_id = c.id
        LEFT JOIN sense_disambiguation sd ON sd.candidate_id = c.id
        WHERE c.phase='beta_600_gap_fill' AND c.distribution_status='allowed_with_conditions'
    """).fetchall()
    by_word = {}
    for cid, hid, score, fsense, bsense, pos, src, shard, sid in cand:
        by_word.setdefault(hid, []).append(dict(cid=cid, score=score, sense=fsense or bsense,
                                                   pos=pos, src=src, shard=shard, sid=sid))
    import hashlib
    def _id(*p):
        return hashlib.sha256('\x1f'.join(str(x) for x in p).encode()).hexdigest()[:24]

    rows = []
    for hid, items in by_word.items():
        items.sort(key=lambda r: -r['score'])
        selected = []
        for item in items:
            if len(selected) >= 20:
                break
            redund = 0.0
            for s in selected:
                overlap = sum([item['sense'] == s['sense'], item['pos'] == s['pos'],
                                item['src'] == s['src']]) / 3.0
                redund = max(redund, overlap)
            if redund >= 0.9 and selected:
                continue
            selected.append(item)
        for rank, item in enumerate(selected, start=1):
            rows.append((_id('sepg', hid, item['shard'], item['sid']), hid, rank, item['shard'],
                          item['sid'], item['cid'], 'rerun_mmr_public_gap_fill'))
    con.executemany('INSERT OR IGNORE INTO selected_examples_public VALUES (?,?,?,?,?,?,?)', rows)
    con.commit()
    n_words = len(by_word)
    n_rows = len(rows)
    con.close()
    return {'public_candidates_total': len(cand), 'words_with_public_candidates': n_words,
            'public_selected_rows': n_rows}


if __name__ == '__main__':
    out_path = Path(__file__).resolve().parent.parent / 'output' / 'stage10_gap.sqlite'
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rep = run(out_path)
    rep['public_profile'] = public_profile(out_path)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
