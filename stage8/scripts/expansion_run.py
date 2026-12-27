"""Stage 8 for the 500-word expansion: the same sense embeddings, WordNet/embedding relations,
spelling/pronunciation confusion and 6-state distractor validation, run for the expansion words,
into stage8/output/stage8_expansion.sqlite. stage8/output/stage8.sqlite is never written.

Scope: relations are computed from Core220 + the 500 (so a word's neighbours inside the app's pool
are found), and symmetric relations (synonym, antonym, near_synonym, contextually_similar) are
stored in both directions -- Stage8 files a relation A->B as a distractor row for B, so without
the reverse copy a new word would only appear as a candidate for others, never get its own.

    HF_HUB_OFFLINE=1 ../../stage7/venv/bin/python expansion_run.py [--validate-only]
"""
import json
import sys
import time
from pathlib import Path

import connect
import schema
import sense_embeddings
import semantic_relations
import spelling_confusion
import pronunciation_confusion
import distractor_validation

ROOT = connect.ROOT
OUT = Path(__file__).resolve().parent.parent / 'output' / 'stage8_expansion.sqlite'
BATCHES = ROOT / 'stage14' / 'data' / 'expansion' / 'batches'
SYMMETRIC = ('synonym', 'antonym', 'near_synonym', 'contextually_similar')


def main():
    exp = {}
    for wl in sorted(BATCHES.glob('b*/wordlist.json')):
        for w in json.loads(wl.read_text())['words']:
            exp[w['headwordId']] = w['spelling']
    core = {h: c['word']['spelling'] for h, c in json.loads((ROOT / 'stage10' / 'data' / 'core220_bundle.json').read_text())['cards'].items()}
    pool = {**core, **exp}
    con = connect.connect()
    out = schema.init_db(OUT)
    rep, t = {}, time.time()

    def step(name, fn):
        t0 = time.time()
        rep[name] = fn()
        print(name, round(time.time() - t0, 1), 's', flush=True)

    resume = '--validate-only' in sys.argv  # earlier steps already stored in OUT
    if not resume:
        run_relations(step, con, out, pool, exp)
    step('distractor_validation', lambda: distractor_validation.run(con, out))
    report(rep, out, exp, pool, t)
    con.close()
    out.close()


def run_relations(step, con, out, pool, exp):
    step('sense_embeddings', lambda: sense_embeddings.run(con, out, list(pool), []))
    step('semantic_relations', lambda: semantic_relations.run(con, out, list(pool)))

    def mirror():
        rows = out.execute(f"SELECT * FROM semantic_relations WHERE relation_type IN ({','.join('?' * len(SYMMETRIC))})", SYMMETRIC).fetchall()
        rev = []
        for r in rows:
            # id, src_hw, tgt_hw, src_sense, tgt_sense, src_pos, tgt_pos, type, sim, evidence, prov, conf, status
            rev.append((semantic_relations._id('rel-rev', r[0]), r[2], r[1], r[4], r[3], r[6], r[5], r[7], r[8], r[9] + ' (reverse)', r[10], r[11], r[12]))
        out.executemany('INSERT OR IGNORE INTO semantic_relations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', rev)
        out.commit()
        return {'mirrored': len(rev)}

    step('mirror_symmetric', mirror)
    step('spelling_confusion', lambda: spelling_confusion.run(con, out, exp))
    step('pronunciation_confusion', lambda: pronunciation_confusion.run(con, out, exp))


def report(rep, out, exp, pool, t):

    ph = ','.join('?' * len(exp))
    usable = out.execute(
        f"SELECT target_headword_id, COUNT(DISTINCT candidate_headword_id) FROM distractors "
        f"WHERE source_kind='semantic' AND status='distractor_candidate' AND target_headword_id IN ({ph}) "
        f"AND candidate_headword_id IN ({','.join('?' * len(pool))}) GROUP BY 1", list(exp) + list(pool)).fetchall()
    counts = dict(usable)
    rep['usable_semantic_distractors'] = {
        'words_with_3_or_more': sum(1 for h in exp if counts.get(h, 0) >= 3),
        'words_with_1_or_2': sum(1 for h in exp if 0 < counts.get(h, 0) < 3),
        'words_with_0': sum(1 for h in exp if counts.get(h, 0) == 0),
    }
    rep['elapsed_sec'] = round(time.time() - t, 1)
    print(json.dumps(rep, ensure_ascii=False, indent=1, default=str)[:4000])


if __name__ == '__main__':
    sys.exit(main())
