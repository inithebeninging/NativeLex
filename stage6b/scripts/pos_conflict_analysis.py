"""Stage 6B section 7: categorize Stage 6's 37,965 POS conflicts into the 6 requested types and
implement the inflection-to-base-verb bridge (eating/talking/going -> eat/talk/go) so a corpus
VERB usage of an inflected spelling can draw on the base form's verb senses, while the
inflected spelling's own independent noun/adjective senses (if any) stay untouched and separate.
Nothing here is auto-merged into Stage 6's own word_occurrences table (read-only) -- the bridge
decision is recorded as a new row in stage6b's own word_occurrence_bridges table, confidence
'medium' and review_status explicit, never silently promoted to 'confirmed'.
"""
import json
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS pos_conflict_categorized (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, sentence_id TEXT NOT NULL,
  token_index INTEGER NOT NULL, corpus_pos TEXT NOT NULL, known_dictionary_pos_json TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
    '활용형과_원형_품사_불일치','동명사와_독립명사','분사와_독립형용사',
    '문맥_품사_분석_오류_가능','사전_품사_정보_부족','고유명사_오매칭_가능')),
  bridge_available INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS word_occurrence_bridges (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, sentence_id TEXT NOT NULL,
  token_index INTEGER NOT NULL, base_headword_id TEXT NOT NULL,
  candidate_sense_ids_json TEXT NOT NULL, confidence TEXT NOT NULL DEFAULT 'medium',
  review_status TEXT NOT NULL DEFAULT 'review_required', basis TEXT NOT NULL
);
"""

POS_STANDARD = {'NOUN': 'noun', 'PROPN': 'noun', 'VERB': 'verb', 'AUX': 'verb',
                'ADJ': 'adjective', 'ADV': 'adverb'}


def build(con, report):
    con.executescript(SCHEMA)
    conflicts = con.execute(
        "SELECT id, headword_id, sentence_id, token_index, corpus_pos, known_dictionary_pos_json "
        "FROM s6.pos_conflicts").fetchall()

    inflection_info = {}
    for hid, is_infl, base_hid in con.execute(
            'SELECT headword_id, is_inflected_surface_form, base_headword_id FROM stage5c.inflection_v2'):
        inflection_info[hid] = (bool(is_infl), base_hid)

    base_pos_senses = {}
    for hid, sid, pos in con.execute(
            "SELECT headword_id, id, standardized_pos FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        base_pos_senses.setdefault((hid, pos), []).append(sid)

    tok_tag = {}
    for sid, tok_idx, tag in con.execute('SELECT sentence_id, token_index, tag FROM s6.token_analysis'):
        tok_tag[(sid, tok_idx)] = tag

    cat_rows, bridge_rows = [], []
    counts = {c: 0 for c in ['활용형과_원형_품사_불일치', '동명사와_독립명사', '분사와_독립형용사',
                              '문맥_품사_분석_오류_가능', '사전_품사_정보_부족', '고유명사_오매칭_가능']}
    bridges_found = 0
    now = datetime.now(timezone.utc).isoformat()

    for cid, hid, sid, tok_idx, corpus_pos, known_pos_json in conflicts:
        known_pos = json.loads(known_pos_json)
        is_infl, base_hid = inflection_info.get(hid, (False, None))
        tag = tok_tag.get((sid, tok_idx), '')
        bridge_available = False

        if corpus_pos == 'PROPN':
            category = '고유명사_오매칭_가능'
        elif not known_pos:
            category = '사전_품사_정보_부족'
        elif is_infl and base_hid:
            std_pos = POS_STANDARD.get(corpus_pos)
            base_senses = base_pos_senses.get((base_hid, std_pos), [])
            if base_senses:
                bridge_available = True
                bridges_found += 1
                bridge_rows.append((
                    f'{cid}::bridge', hid, sid, tok_idx, base_hid, json.dumps(base_senses, ensure_ascii=False),
                    'medium', 'review_required',
                    f'코퍼스 POS={corpus_pos}({std_pos})이며 원형(base_headword_id={base_hid[:10]}...)에 '
                    f'해당 품사 WordNet 직접 의미 {len(base_senses)}개 존재 — 원형 의미 후보로 연결, 자동 확정 아님'))
            if tag == 'VBG' and 'noun' in known_pos:
                category = '동명사와_독립명사'
            elif tag in ('VBN', 'VBG') and 'adjective' in known_pos:
                category = '분사와_독립형용사'
            else:
                category = '활용형과_원형_품사_불일치'
        else:
            category = '문맥_품사_분석_오류_가능'
        counts[category] += 1
        cat_rows.append((cid, hid, sid, tok_idx, corpus_pos, known_pos_json, category, int(bridge_available)))

    con.executemany('INSERT OR IGNORE INTO pos_conflict_categorized VALUES (?,?,?,?,?,?,?,?)', cat_rows)
    con.executemany('INSERT OR IGNORE INTO word_occurrence_bridges VALUES (?,?,?,?,?,?,?,?,?)', bridge_rows)
    con.commit()
    report['pos_conflict_analysis'] = {
        'total_conflicts': len(conflicts), 'category_counts': counts,
        'bridges_created': bridges_found,
    }


if __name__ == '__main__':
    import argparse
    import sqlite3
    from pathlib import Path
    ROOT = Path(__file__).resolve().parent.parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--stage6-db', type=Path, default=ROOT / 'stage6' / 'output' / 'corpus.sqlite')
    parser.add_argument('--stage5b-db', type=Path, default=ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    parser.add_argument('--stage5c-db', type=Path, default=ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite')
    args = parser.parse_args()
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage6_db.resolve()}?mode=ro' AS s6")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{args.stage5c_db.resolve()}?mode=ro' AS stage5c")
    rep = {}
    build(con, rep)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
