"""Stage 7 orchestrator: runs the full Pilot/Beta pipeline end-to-end and records timing into
run_log for the final report's processing-time section."""
import csv
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import candidate_search
import chunks as chunks_mod
import collocations as colloc_mod
import dedup_mmr
import quality_score
import schema
import sense_disambig
import unified_corpus

ROOT = Path(__file__).resolve().parent.parent.parent
CFG = json.loads((ROOT / 'stage7' / 'config' / 'example_ranking.json').read_text())


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _log(out_con, phase, step, word_count, t0, t1, notes=''):
    out_con.execute('INSERT INTO run_log VALUES (?,?,?,?,?,?,?,?)', (
        _id('run', phase, step, t0), phase, step, word_count,
        datetime.fromtimestamp(t0, tz=timezone.utc).isoformat(),
        datetime.fromtimestamp(t1, tz=timezone.utc).isoformat(), round(t1 - t0, 2), notes))
    out_con.commit()


def load_wordlist(phase):
    csv_path = (ROOT / 'stage5c' / 'output' / 'pilot_50.csv' if phase == 'pilot_50'
                else ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv')
    spelling_to_hid = {}
    with open(csv_path, encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            spelling_to_hid[row['spelling']] = row['headword_id']
    return spelling_to_hid


def run_phase(phase, use_enhanced=True, compare_lambda=True):
    con = unified_corpus.connect()
    out_con = schema.init_db(ROOT / 'stage7' / 'output' / 'stage7.sqlite')
    spelling_to_hid = load_wordlist(phase)
    hids = list(spelling_to_hid.values())
    spelling_by_hid = {v: k for k, v in spelling_to_hid.items()}
    n = len(hids)

    steps = []
    t0 = time.time(); r1 = candidate_search.run(con, out_con, phase, spelling_to_hid); t1 = time.time()
    _log(out_con, phase, 'candidate_search', n, t0, t1); steps.append(('candidate_search', r1))

    t0 = time.time(); r2 = quality_score.run(con, out_con, phase); t1 = time.time()
    _log(out_con, phase, 'quality_score', n, t0, t1); steps.append(('quality_score', r2))

    t0 = time.time(); r3 = sense_disambig.run(con, out_con, phase, use_enhanced=use_enhanced); t1 = time.time()
    _log(out_con, phase, 'sense_disambig', n, t0, t1,
         notes=f"encode_elapsed={r3.get('encode_elapsed_sec')}"); steps.append(('sense_disambig', r3))

    lams = CFG['mmr']['lambda_comparison_set'] if compare_lambda else [CFG['mmr']['lambda_default']]
    t0 = time.time(); r4 = dedup_mmr.run(con, out_con, phase, hids, lams); t1 = time.time()
    _log(out_con, phase, 'dedup_mmr', n, t0, t1,
         notes=f'lambdas={lams}'); steps.append(('dedup_mmr', r4))

    t0 = time.time(); r5 = colloc_mod.run(con, out_con, phase, hids, dict(con.execute(
        'SELECT spelling, id FROM s5b.stage4_headwords'))); t1 = time.time()
    _log(out_con, phase, 'collocations', n, t0, t1); steps.append(('collocations', r5))

    t0 = time.time(); r6 = chunks_mod.run(con, out_con, phase, hids, spelling_by_hid); t1 = time.time()
    _log(out_con, phase, 'chunks', n, t0, t1); steps.append(('chunks', r6))

    import question_prep
    t0 = time.time()
    r7 = question_prep.run(con, out_con, phase, CFG['mmr']['lambda_default'])
    t1 = time.time()
    _log(out_con, phase, 'question_prep', n, t0, t1); steps.append(('question_prep', r7))

    con.close()
    out_con.close()
    return dict(steps)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='pilot_50')
    parser.add_argument('--no-enhanced', action='store_true')
    parser.add_argument('--no-compare-lambda', action='store_true')
    args = parser.parse_args()
    rep = run_phase(args.phase, use_enhanced=not args.no_enhanced,
                     compare_lambda=not args.no_compare_lambda)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
