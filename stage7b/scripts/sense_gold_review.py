"""Stage 7B section 9: ~180-sample gold review set for a human to annotate the correct sense,
stratified across polysemous words, inflected forms, advanced vocabulary, and proper-noun
conflicts (the last stratum didn't exist in Stage7's Pilot50 list, so it's pulled fresh from the
corpus using the same baseline Lesk-style method, reusing stage7's senses via s5b ATTACH).
Stage7's own baseline/enhanced agreement rate is explicitly NOT treated as accuracy here -- this
file exists because that distinction needs an independent human check.
"""
import csv
import hashlib
import random

import connect

random.seed(42)
N_PER_STRATUM = 45


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def sample_from_pilot50(out_con, con, spellings, stratum, n):
    if not spellings:
        return []
    ph = ','.join('?' * len(spellings))
    rows = con.execute(f"""
        SELECT c.headword_id, c.spelling, c.source_shard, c.sentence_id, c.pos,
               sd.baseline_sense_id, sd.enhanced_sense_id, sd.enhanced_similarity,
               sd.enhanced_runner_up_similarity, sd.enhanced_margin, sd.final_status
        FROM s7.example_candidates c JOIN s7.sense_disambiguation sd ON sd.candidate_id = c.id
        WHERE c.phase='pilot_50' AND c.spelling IN ({ph})
        ORDER BY RANDOM()
    """, spellings).fetchall()
    out = []
    for r in rows[:n]:
        hid, spelling, shard, sid, pos, bsense, esense, top_sim, runner_sim, margin, status = r
        tbl = 's7.' + ('sentences' if False else '')  # text must come from s6/s6b, not s7
        text_tbl = 'sentences' if shard == 's6' else 's6b.sentences'
        text = con.execute(f'SELECT original_text FROM {text_tbl} WHERE sentence_id=?', (sid,)).fetchone()
        out.append((hid, spelling, stratum, shard, sid, text[0] if text else '', pos, bsense, esense,
                     top_sim, runner_sim, margin, status))
    return out


def sample_proper_noun_conflicts(con, n):
    words = ['Tom', 'May', 'Rose', 'Mark', 'Bill']
    spelling_to_hid = dict(con.execute(
        'SELECT spelling, id FROM s5b.stage4_headwords WHERE spelling IN (%s)' % ','.join('?' * len(words)), words))
    out = []
    for w, hid in spelling_to_hid.items():
        rows = con.execute("""
            SELECT w.pos, w.sentence_id FROM s6.word_occurrences w WHERE w.headword_id=? LIMIT 20
        """, (hid,)).fetchall() + con.execute("""
            SELECT w.pos, w.sentence_id FROM s6b.word_occurrences w WHERE w.headword_id=? LIMIT 20
        """, (hid,)).fetchall()
        random.shuffle(rows)
        for pos, sid in rows[: max(1, n // len(spelling_to_hid))]:
            shard = 's6' if con.execute('SELECT 1 FROM s6.sentences WHERE sentence_id=?', (sid,)).fetchone() else 's6b'
            text_tbl = 'sentences' if shard == 's6' else 's6b.sentences'
            text = con.execute(f'SELECT original_text FROM {text_tbl} WHERE sentence_id=?', (sid,)).fetchone()
            out.append((hid, w, '고유명사_충돌', shard, sid, text[0] if text else '', pos,
                        None, None, None, None, None, 'baseline_only_no_enhanced_run'))
    return out[:n]


def run(con, out_con):
    pilot_csv = connect.ROOT / 'stage5c' / 'output' / 'pilot_50.csv'
    by_category = {}
    with open(pilot_csv, encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            by_category.setdefault(row['category'], []).append(row['spelling'])

    polysemy_words = by_category.get('다의어', [])
    inflection_words = [w for w in (by_category.get('철자_혼동_대상', []) + by_category.get('다양한_품사', []))]
    advanced_words = by_category.get('상급_일반_어휘', []) + by_category.get('중상급_일반_어휘', [])

    rows = []
    rows += sample_from_pilot50(out_con, con, polysemy_words, '다의어', N_PER_STRATUM)
    rows += sample_from_pilot50(out_con, con, inflection_words, '활용형', N_PER_STRATUM)
    rows += sample_from_pilot50(out_con, con, advanced_words, '고급단어', N_PER_STRATUM)
    rows += sample_proper_noun_conflicts(con, N_PER_STRATUM)

    db_rows = []
    for hid, spelling, stratum, shard, sid, text, pos, bsense, esense, top_sim, runner_sim, margin, status in rows:
        db_rows.append((_id('gold', stratum, hid, sid), hid, spelling, stratum, shard, sid, text, pos,
                         bsense, esense, top_sim, None, margin, None, None, status))
    out_con.executemany('INSERT OR IGNORE INTO sense_gold_review VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()

    import collections
    strata_counts = collections.Counter(r[3] for r in db_rows)
    return {'total_sampled': len(db_rows), 'by_stratum': dict(strata_counts)}


if __name__ == '__main__':
    import json
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
