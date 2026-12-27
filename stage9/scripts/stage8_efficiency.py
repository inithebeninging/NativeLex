"""Stage 9 section 9: reusable post-processing that improves on Stage8 WITHOUT touching its
files. (1) measures 2-gram vs 3-gram selectivity on representative pairs, confirming short
words lose recall under pure 3-gram; (2) produces a practical combined-score ranking over
Stage8's existing spelling_confusion rows; (3) registers the 'rise'-style suspicious grammar
observation (verb_dobj evidence that contradicts the word's traditional intransitive status) in
a review queue, explicitly excluded from any confirmed grammar explanation.
"""
import hashlib
import json

import connect


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def ngrams(s, n):
    """Same definition as stage8/scripts/spelling_confusion.py's ngrams() -- reimplemented here
    (not imported) to avoid a sys.path module-name collision with this script's own 'connect'
    module, per the 'reusable post-processing module, Stage8 파일 자체는 변경하지 않음' scope."""
    s = s.casefold()
    return set(s[i:i + n] for i in range(max(0, len(s) - n + 1)))


def ngram_comparison(con):
    test_pairs = [('complement', 'compliment'), ('elicit', 'illicit'), ('accept', 'except'),
                   ('a', 'an'), ('to', 'too'), ('it', 'is')]
    out = []
    for a, b in test_pairs:
        g2a, g2b = ngrams(a, 2), ngrams(b, 2)
        g3a, g3b = ngrams(a, 3), ngrams(b, 3)
        out.append(dict(pair=f'{a}/{b}', len_a=len(a), len_b=len(b),
                          jaccard_2gram=round(len(g2a & g2b) / len(g2a | g2b), 3) if (g2a | g2b) else None,
                          jaccard_3gram=round(len(g3a & g3b) / len(g3a | g3b), 3) if (g3a | g3b) else None,
                          gram3_empty_for_short_word=(len(g3a) == 0 or len(g3b) == 0)))
    return out


def practical_ranking(con, out_con):
    rows = con.execute(
        "SELECT headword_id_a, headword_id_b, spelling_a, spelling_b, normalized_distance, "
        "status FROM s8.spelling_confusion WHERE status != 'excluded_pure_inflection'").fetchall()
    out_rows = []
    for a, b, sa, sb, norm, status in rows:
        g3a, g3b = ngrams(sa, 3), ngrams(sb, 3)
        jac3 = len(g3a & g3b) / len(g3a | g3b) if (g3a | g3b) else 0.0
        combined = round((1 - norm) * 0.6 + jac3 * 0.4, 4)
        note = 'short_word_3gram_unavailable' if not (g3a | g3b) else ''
        out_rows.append((a, b, combined, jac3, note))
    out_con.executemany('INSERT OR REPLACE INTO spelling_ranked VALUES (?,?,?,?,?)', out_rows)
    out_con.commit()
    return len(out_rows)


def grammar_review_queue(con, out_con):
    rows = []
    for hid, pattern, reason in connect.CFG['stage8_efficiency_fixes']['suspect_grammar_examples']:
        h_row = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (hid,)).fetchone()
        if not h_row:
            continue
        rows.append((_id('gr', h_row[0], pattern), h_row[0], pattern, reason, 1))
    out_con.executemany('INSERT OR REPLACE INTO grammar_review_queue VALUES (?,?,?,?,?)', rows)
    out_con.commit()
    return len(rows)


def run(con, out_con):
    comp = ngram_comparison(con)
    ranked = practical_ranking(con, out_con)
    flagged = grammar_review_queue(con, out_con)
    return {'ngram_comparison': comp, 'spelling_pairs_ranked': ranked, 'grammar_flagged': flagged}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
