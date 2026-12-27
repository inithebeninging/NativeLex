"""Core220 step 1: runs Stage7's own example/collocation/chunk pipeline (as a library, same as
beta_gap_fill.py) for the 170 words in config/core220_extension_wordlist.json. Writes ONLY into
Stage10's own output/stage10_core220.sqlite -- stage7/output/stage7.sqlite is never written.

    ../../stage7/venv/bin/python core220_stage7.py
"""
import json
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
import schema as s10schema  # import before stage7/scripts goes on sys.path (same-named module)
sys.path.insert(0, str(ROOT / 'stage7' / 'scripts'))

PHASE = 'core_220_ext'
WORDLIST = Path(__file__).resolve().parent.parent / 'config' / 'core220_extension_wordlist.json'
OUT_DB = Path(__file__).resolve().parent.parent / 'output' / 'stage10_core220.sqlite'


def wordlist():
    return {w['spelling']: w['headwordId'] for w in json.loads(WORDLIST.read_text())['words']}


def init_db(path):
    con = sqlite3.connect(path)
    con.executescript(s10schema.SCHEMA.replace("'beta_600_gap_fill')", f"'beta_600_gap_fill','{PHASE}')"))
    con.commit()
    return con


def run():
    import unified_corpus, candidate_search, quality_score, sense_disambig, dedup_mmr
    import collocations as colloc_mod
    import chunks as chunks_mod
    import question_prep
    words = wordlist()
    hids = list(words.values())
    con = unified_corpus.connect()
    out = init_db(OUT_DB)
    steps, timings = {}, {}

    def step(name, fn):
        t0 = time.time()
        steps[name] = fn()
        timings[name] = round(time.time() - t0, 1)
        print(name, timings[name], 's', flush=True)

    step('candidate_search', lambda: candidate_search.run(con, out, PHASE, words))
    step('quality_score', lambda: quality_score.run(con, out, PHASE))
    step('sense_disambig', lambda: sense_disambig.run(con, out, PHASE, use_enhanced=True))
    step('dedup_mmr', lambda: dedup_mmr.run(con, out, PHASE, hids, [0.7]))
    all_hids = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    step('collocations', lambda: colloc_mod.run(con, out, PHASE, hids, all_hids))
    step('chunks', lambda: chunks_mod.run(con, out, PHASE, hids, {h: s for s, h in words.items()}))
    step('question_prep', lambda: question_prep.run(con, out, PHASE, 0.7))
    con.close()
    out.close()
    return {'words': len(words), 'steps': steps, 'timings_sec': timings}


def topup_public(out_db_path, target=20):
    """Fill each word's public example set up to `target` (Stage7 max_examples_per_word = 20).

    The public MMR re-selection skips any candidate whose (sense, POS, source) all match an
    already-selected one. With one dominant source that leaves most words with 1-4 examples even
    when 20+ public candidates exist. Existing ranks are kept unchanged (authored enrichment
    refers to examples by position); the remaining public candidates are appended by score,
    interleaved across senses, one per sentence.
    """
    import hashlib
    import sqlite3
    con = sqlite3.connect(out_db_path)
    have = {}
    for hid, rank, sid in con.execute('SELECT headword_id, rank, sentence_id FROM selected_examples_public'):
        h = have.setdefault(hid, {'max_rank': 0, 'sids': set()})
        h['max_rank'] = max(h['max_rank'], rank)
        h['sids'].add(sid)
    cand = con.execute(f"""
        SELECT c.id, c.headword_id, s.total_score, COALESCE(sd.final_sense_id, sd.baseline_sense_id), c.source_shard, c.sentence_id
        FROM example_candidates c
        JOIN example_scores s ON s.candidate_id = c.id
        LEFT JOIN sense_disambiguation sd ON sd.candidate_id = c.id
        WHERE c.phase='{PHASE}' AND c.distribution_status='allowed_with_conditions'
        ORDER BY s.total_score DESC""").fetchall()
    by_word = {}
    for cid, hid, score, sense, shard, sid in cand:
        by_word.setdefault(hid, []).append((cid, sense, shard, sid))
    rows = []
    for hid, items in by_word.items():
        h = have.setdefault(hid, {'max_rank': 0, 'sids': set()})
        need = target - len(h['sids'])
        if need <= 0:
            continue
        queues = {}
        for it in items:
            if it[3] not in h['sids']:
                queues.setdefault(it[1], []).append(it)
        picked = []
        while len(picked) < need and any(queues.values()):
            for sense in list(queues):
                if queues[sense] and len(picked) < need:
                    it = queues[sense].pop(0)
                    if it[3] in h['sids']:
                        continue
                    h['sids'].add(it[3])
                    picked.append(it)
        for i, (cid, sense, shard, sid) in enumerate(picked, start=h['max_rank'] + 1):
            rid = hashlib.sha256('\x1f'.join(('sepg', hid, shard, sid)).encode()).hexdigest()[:24]
            rows.append((rid, hid, i, shard, sid, cid, 'topup_public_core220'))
    con.executemany('INSERT OR IGNORE INTO selected_examples_public VALUES (?,?,?,?,?,?,?)', rows)
    con.commit()
    con.close()
    return {'topup_rows': len(rows)}


if __name__ == '__main__':
    import sys
    if '--topup-only' in sys.argv:
        print(json.dumps(topup_public(OUT_DB), indent=2))
        raise SystemExit
    OUT_DB.parent.mkdir(parents=True, exist_ok=True)
    rep = run()
    # Same public-rights-first MMR re-selection as Stage9/beta_gap_fill (<=20 examples per word).
    gap_path = Path(__file__).resolve().parent / 'beta_gap_fill.py'
    src = gap_path.read_text()
    assert "c.phase='beta_600_gap_fill'" in src
    exec(compile(src.split('if __name__ ==')[0].replace("c.phase='beta_600_gap_fill'", f"c.phase='{PHASE}'")
                 .replace("'rerun_mmr_public_gap_fill'", "'rerun_mmr_public_core220'"), 'public_profile', 'exec'), ns := {'__file__': str(gap_path), '__name__': 'beta_gap_fill'})
    rep['public_profile'] = ns['public_profile'](OUT_DB)
    rep['public_topup'] = topup_public(OUT_DB)
    print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))
