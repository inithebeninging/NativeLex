"""Stage 12: exports a LIGHTWEIGHT per-word content-availability summary for all 600 Beta600
words, read-only from Stage8/9/10's existing databases (no new large-scale data generation --
these 600 cards already exist from Stage9; this script only extracts counts/flags, not full
definition/example text, to keep the bundle small enough for curriculum pool/chapter slicing
and simulation content-availability checks).

Stage7/8/9/10 files and databases are opened read-only (uri=True, mode=ro) and never modified.
"""
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
OUT = Path(__file__).resolve().parent.parent / 'data'


def load_beta600_cards():
    con = sqlite3.connect(f'file:{ROOT / "stage9" / "output" / "stage9.sqlite"}?mode=ro', uri=True)
    rows = con.execute("SELECT headword_id, spelling, card_json FROM cards WHERE phase='beta_600'").fetchall()
    con.close()
    return [(hid, sp, json.loads(cj)) for hid, sp, cj in rows]


def load_gap_fill_example_counts():
    gap_db = ROOT / 'stage10' / 'output' / 'stage10_gap.sqlite'
    if not gap_db.exists():
        return {}
    con = sqlite3.connect(f'file:{gap_db}?mode=ro', uri=True)
    rows = con.execute("SELECT headword_id, COUNT(*) FROM selected_examples_public GROUP BY headword_id").fetchall()
    con.close()
    return dict(rows)


def load_validated_distractor_kinds(headword_ids):
    con = sqlite3.connect(f'file:{ROOT / "stage8" / "output" / "stage8.sqlite"}?mode=ro', uri=True)
    ph = ','.join('?' * len(headword_ids))
    rows = con.execute(
        f"SELECT target_headword_id, source_kind FROM distractors "
        f"WHERE target_headword_id IN ({ph}) AND status='validated_distractor'", headword_ids).fetchall()
    con.close()
    out = {}
    for hid, kind in rows:
        out.setdefault(hid, set()).add(kind)
    return out


def summarize(headword_id, spelling, card, gap_examples, distractor_kinds):
    senses = card.get('senses', [])
    usage = card.get('usage', {})
    contrast = card.get('contrast', {})
    examples = usage.get('examples', [])
    own_example_count = len(examples)
    gap_example_count = gap_examples.get(headword_id, 0)
    kinds = distractor_kinds.get(headword_id, set())
    word = card.get('word', {})
    return {
        'headwordId': headword_id,
        'spelling': spelling,
        'posList': word.get('pos_list', []),
        'senseCount': len(senses),
        'hasMultipleSenses': len(senses) > 1,
        'exampleCount': own_example_count + gap_example_count,
        'collocationCount': len(usage.get('collocations', [])),
        'chunkCount': len(usage.get('chunks', [])),
        'phrasalVerbCount': len(usage.get('phrasal_verbs', [])),
        'hasPronunciation': bool(word.get('us_pronunciation_arpabet') or word.get('ipa')),
        'chunkPhrases': [c.get('phrase') for c in usage.get('chunks', []) if c.get('phrase')],
        'phrasalVerbPhrases': [c.get('phrase') for c in usage.get('phrasal_verbs', []) if c.get('phrase')],
        'collocationPairs': [{'head': c.get('head'), 'dependent': c.get('dependent')} for c in usage.get('collocations', []) if c.get('head') and c.get('dependent')],
        # Capped to a small sample -- the full candidate list can run into the hundreds (raw
        # similarity candidates, not curated distractors), which is both unrealistic for what a
        # question generator would ever actually show and unnecessarily bloats this summary.
        'spellingConfusableCount': len(contrast.get('spelling_confusables', [])),
        'spellingConfusablesSample': [c.get('headword_id') for c in contrast.get('spelling_confusables', [])[:5] if c.get('headword_id')],
        'pronunciationConfusableCount': len(contrast.get('pronunciation_confusables', [])),
        'pronunciationConfusablesSample': [c.get('headword_id') for c in contrast.get('pronunciation_confusables', [])[:5] if c.get('headword_id')],
        'hasValidatedSemanticDistractors': 'semantic' in kinds,
        'hasValidatedSpellingDistractors': 'spelling' in kinds,
        'hasValidatedPronunciationDistractors': 'pronunciation' in kinds,
        'hasValidatedGrammarDistractors': 'grammar' in kinds,
    }


def run():
    cards = load_beta600_cards()
    headword_ids = [hid for hid, _, _ in cards]
    gap_examples = load_gap_fill_example_counts()
    distractor_kinds = load_validated_distractor_kinds(headword_ids)

    words = [summarize(hid, sp, card, gap_examples, distractor_kinds) for hid, sp, card in cards]
    bundle = {
        'schemaVersion': 'stage12-beta600-summary-v1',
        'phase': 'beta_600',
        'wordCount': len(words),
        'words': words,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    out_path = OUT / 'beta600_summary.json'
    out_path.write_text(json.dumps(bundle, ensure_ascii=False, indent=2))
    print(f'wrote {out_path} ({out_path.stat().st_size} bytes, {len(words)} words)')


if __name__ == '__main__':
    run()
