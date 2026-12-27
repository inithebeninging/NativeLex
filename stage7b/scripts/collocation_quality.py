"""Stage 7B section 10: flags (never silently deletes) over-generated low-value chunks --
article+common-noun ('a bear'), bare pronoun combos, leading-function-word fragments -- while
rescuing genuine fixed idioms (config's preserved_article_idioms) from the same patterns.
Stage7's own chunks/collocations tables are read-only via s7; this only adds a judgment overlay.
"""
import hashlib
import json
import re

import connect

CFG = connect.CFG['collocation_chunk_quality_v2']
PATTERNS = {k: re.compile(v, re.IGNORECASE) for k, v in CFG['low_value_patterns'].items()}
PRESERVED = {p.casefold() for p in CFG['preserved_article_idioms']}


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def run(con, out_con):
    chunks = con.execute(
        "SELECT id, phrase, confirmed, occurrence_count FROM s7.chunks").fetchall()
    rows = []
    flagged, rescued, kept = 0, 0, 0
    for cid, phrase, confirmed, occ in chunks:
        phrase_cf = phrase.casefold()
        matched_pattern = None
        for name, rx in PATTERNS.items():
            if rx.match(phrase_cf):
                matched_pattern = name
                break
        if matched_pattern and phrase_cf in PRESERVED:
            status, matched_pattern_out = 'rescued_idiom', matched_pattern
            rescued += 1
        elif matched_pattern:
            status, matched_pattern_out = 'flagged_low_value', matched_pattern
            flagged += 1
        else:
            status, matched_pattern_out = 'kept', None
            kept += 1
        rows.append((_id('cqf', 'chunk', cid), 'chunk', cid, phrase, matched_pattern_out,
                      int(status == 'rescued_idiom'), status))

    out_con.executemany('INSERT OR REPLACE INTO collocation_quality_flags VALUES (?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return {'total_chunks_reviewed': len(rows), 'flagged_low_value': flagged,
            'rescued_idiom': rescued, 'kept': kept,
            'confirmed_but_flagged_low_value': sum(
                1 for (cid, phrase, confirmed, occ), r in zip(chunks, rows)
                if confirmed and r[6] == 'flagged_low_value')}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
