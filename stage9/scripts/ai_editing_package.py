"""Stage 9 section 12: extracts ONLY the genuinely-needs-editorial items (post rule-engine +
dedup) into self-contained AI/human edit requests. No external AI call happens here -- this
just prepares the batch package and the import/validation path for whenever a human pastes
ChatGPT/Claude's batch output back in.
"""
import hashlib
import json

import connect

OUTPUT_SCHEMA = {
    "type": "object",
    "required": ["unique_id", "written_text"],
    "properties": {
        "unique_id": {"type": "string"},
        "written_text": {"type": "string"},
        "notes": {"type": "string"}
    }
}


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _word_pos_def(con, hid):
    row = con.execute('SELECT spelling FROM s5b.stage4_headwords WHERE id=?', (hid,)).fetchone()
    spelling = row[0] if row else None
    d = con.execute(
        "SELECT standardized_pos, definition FROM s5b.headword_dictionary_senses_v2 WHERE headword_id=? AND "
        "match_method='exact_lemma' AND register_tags_suppressed=0 LIMIT 1", (hid,)).fetchone()
    return spelling, (d[0] if d else None), (d[1] if d else None)


def build_requests(con, out_con):
    tasks = out_con.execute(
        "SELECT id, task_kind, ref_type, ref_id, headword_id, description FROM editorial_tasks "
        "WHERE status='needs_editorial' AND task_kind IN ('실제뉘앙스_편집필요','추가근거_필요') "
        "AND headword_id IS NOT NULL").fetchall()
    rows = []
    for tid, kind, ref_type, ref_id, hid, desc in tasks:
        spelling, pos, definition = _word_pos_def(con, hid)
        if not spelling:
            continue
        examples = [r[0] for r in out_con.execute(
            "SELECT card_json FROM cards WHERE headword_id=? LIMIT 1", (hid,))]
        example_texts = []
        if examples:
            card = json.loads(examples[0])
            example_texts = [e['text'] for e in card['usage']['examples'][:3]]
            collocations = card['usage']['collocations'][:3]
        else:
            collocations = []
        comparison_hid = None
        if kind == '실제뉘앙스_편집필요':
            r = con.execute(
                "SELECT target_headword_id FROM s8.semantic_relations WHERE source_headword_id=? "
                "AND relation_type IN ('synonym','near_synonym') LIMIT 1", (hid,)).fetchone()
            comparison_hid = r[0] if r else None
        comp_spelling = _word_pos_def(con, comparison_hid)[0] if comparison_hid else None

        exact_field = 'nuance' if kind == '실제뉘앙스_편집필요' else 'additional_evidence_note'
        rows.append((
            tid, tid, hid, pos, None, definition, json.dumps(example_texts, ensure_ascii=False),
            json.dumps(collocations, ensure_ascii=False, default=str),
            json.dumps([comp_spelling] if comp_spelling else [], ensure_ascii=False),
            exact_field, f'editorial_tasks.id={tid}; {desc}', json.dumps(OUTPUT_SCHEMA, ensure_ascii=False),
            'pending'))
    out_con.executemany('INSERT OR IGNORE INTO ai_edit_requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    out_con.commit()
    return len(rows)


def validate_and_import(out_con, responses):
    """responses: list of dicts matching OUTPUT_SCHEMA. Returns per-item validation result."""
    valid_ids = {r[0] for r in out_con.execute('SELECT id FROM ai_edit_requests')}
    already_responded = {r[0] for r in out_con.execute('SELECT request_id FROM ai_edit_responses')}
    seen_in_batch = set()
    results = []
    import datetime
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for resp in responses:
        errors = []
        uid = resp.get('unique_id')
        if not uid or uid not in valid_ids:
            errors.append('invalid_id')
        if uid in seen_in_batch:
            errors.append('duplicate_response_in_batch')
        if uid in already_responded:
            errors.append('duplicate_response_already_imported')
        if 'written_text' not in resp or not resp.get('written_text'):
            errors.append('missing_field:written_text')
        if resp.get('merge_senses'):
            errors.append('unsupported_sense_merge_attempt')
        if resp.get('overwrite_source'):
            errors.append('source_overwrite_attempt')

        status = 'rejected' if errors else 'valid'
        seen_in_batch.add(uid)
        if status == 'valid':
            out_con.execute('INSERT INTO ai_edit_responses VALUES (?,?,?,?,?,?)',
                              (_id('resp', uid, now), uid, now, json.dumps(resp, ensure_ascii=False),
                               status, json.dumps(errors, ensure_ascii=False)))
        results.append(dict(unique_id=uid, status=status, errors=errors))
    out_con.commit()
    return results


def demo_validation_run(out_con):
    """Demonstrates the validator catching each forbidden case -- no real AI content involved."""
    sample_ids = [r[0] for r in out_con.execute('SELECT id FROM ai_edit_requests LIMIT 2')]
    if not sample_ids:
        return []
    fake_responses = [
        dict(unique_id=sample_ids[0], written_text='예시 편집 텍스트 (데모용, 실제 AI 생성 아님)'),
        dict(unique_id='nonexistent_id_xyz', written_text='가짜 ID 테스트'),
        dict(unique_id=sample_ids[0], written_text='같은 ID 중복 제출 테스트'),
        dict(unique_id=sample_ids[-1] if len(sample_ids) > 1 else sample_ids[0], written_text=''),
        dict(unique_id=sample_ids[0], written_text='병합 시도', merge_senses=True),
    ]
    return validate_and_import(out_con, fake_responses)


def run(con, out_con):
    n = build_requests(con, out_con)
    demo = demo_validation_run(out_con)
    return {'ai_edit_requests_built': n, 'demo_validation_results': demo}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
