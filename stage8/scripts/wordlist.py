"""Pilot50 (fixed, engine-validation list) and corrected Beta600 (Stage7B diversity_aware,
provisional) word scope helpers."""
import csv

import connect


def pilot50_spelling_to_hid(con):
    path = connect.ROOT / 'stage5c' / 'output' / 'pilot_50.csv'
    out = {}
    with open(path, encoding='utf-8-sig') as f:
        for row in csv.DictReader(f):
            out[row['spelling']] = row['headword_id']
    return out


def beta600_v2_spelling_to_hid(con):
    rows = con.execute(
        "SELECT spelling, headword_id FROM s7b.beta600_v2 WHERE selection_method='diversity_aware'").fetchall()
    return {s: h for s, h in rows}
