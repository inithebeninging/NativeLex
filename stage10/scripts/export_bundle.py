"""Stage 10: exports one self-contained JSON bundle for the TypeScript engine -- Pilot50 cards
(from Stage9) plus the specific distractor/readiness data the generators need, reusing
Stage8/9 output as-is (read-only). Also includes the 471 gap-filled Beta600 words as a SEPARATE
section for later Beta extension testing (not required for Pilot50 engine validation).
"""
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
OUT = Path(__file__).resolve().parent.parent / 'output'


def load_pilot50_cards():
    con = sqlite3.connect(f'file:{ROOT / "stage9" / "output" / "stage9.sqlite"}?mode=ro', uri=True)
    rows = con.execute("SELECT headword_id, spelling, card_json FROM cards WHERE phase='pilot_50'").fetchall()
    con.close()
    return {hid: json.loads(cj) for hid, sp, cj in rows}


def load_distractors(headword_ids):
    con = sqlite3.connect(f'file:{ROOT / "stage8" / "output" / "stage8.sqlite"}?mode=ro', uri=True)
    ph = ','.join('?' * len(headword_ids))
    rows = con.execute(
        f"SELECT target_headword_id, candidate_headword_id, source_kind, status, pos_match "
        f"FROM distractors WHERE target_headword_id IN ({ph})", headword_ids).fetchall()
    con.close()
    out = {}
    for t, c, kind, status, pos_match in rows:
        out.setdefault(t, []).append(dict(candidate=c, kind=kind, status=status, pos_match=pos_match))
    return out


def load_explanations(headword_ids):
    con = sqlite3.connect(f'file:{ROOT / "stage9" / "output" / "stage9.sqlite"}?mode=ro', uri=True)
    ph = ','.join('?' * len(headword_ids))
    rows = con.execute(
        f"SELECT id, explanation_type, ref_headword_a, ref_headword_b, text FROM explanations "
        f"WHERE ref_headword_a IN ({ph}) OR ref_headword_b IN ({ph})",
        headword_ids + headword_ids).fetchall()
    con.close()
    return {r[0]: dict(type=r[1], a=r[2], b=r[3], text=r[4]) for r in rows}


def load_gap_fill_summary():
    gap_db = OUT / 'stage10_gap.sqlite'
    if not gap_db.exists():
        return None
    con = sqlite3.connect(gap_db)
    n_cand = con.execute("SELECT COUNT(DISTINCT headword_id) FROM example_candidates").fetchone()[0]
    n_sel = con.execute("SELECT COUNT(DISTINCT headword_id) FROM selected_examples_public").fetchone()[0]
    con.close()
    return {'gap_words_with_candidates': n_cand, 'gap_words_with_public_examples': n_sel}


def run():
    cards = load_pilot50_cards()
    hids = list(cards.keys())
    distractors = load_distractors(hids)
    explanations = load_explanations(hids)
    gap_summary = load_gap_fill_summary()

    bundle = {
        'schema_version': 'stage10-v1',
        'phase': 'pilot_50',
        'word_count': len(cards),
        'cards': cards,
        'distractors': distractors,
        'explanations': explanations,
        'beta600_gap_fill_summary': gap_summary,
    }
    path = OUT / 'pilot50_bundle.json'
    path.write_text(json.dumps(bundle, ensure_ascii=False, default=str))
    return {'bundle_path': str(path), 'bytes': path.stat().st_size, 'cards': len(cards),
            'distractor_words': len(distractors), 'explanations': len(explanations)}


if __name__ == '__main__':
    print(json.dumps(run(), ensure_ascii=False, indent=2))
