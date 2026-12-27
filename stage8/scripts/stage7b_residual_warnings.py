"""Stage 8 section 11: Stage7B's own classification is NOT changed here -- only a review-warning
overlay is added for the two residual issues it already flagged in its README (got/going
overweighted by raw-frequency scoring; article/preposition expressions wrongly at risk of
blanket removal by the low-value-pattern heuristic)."""
import hashlib
import json

import connect

CFG = connect.DIST_CFG['stage7b_residual_issues']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def run(con, out_con):
    rows = []
    for w in CFG['overweighted_inflection_warning_words']:
        hid = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (w,)).fetchone()
        if not hid:
            continue
        hid = hid[0]
        cat = con.execute('SELECT category_v2 FROM s7b.corrected_pool_assignment WHERE headword_id=?',
                           (hid,)).fetchone()
        score = con.execute('SELECT total_score FROM s7b.priority_score_v2 WHERE headword_id=?', (hid,)).fetchone()
        rows.append((_id('warn', hid), hid, w,
                      f'Beta600 검토 경고: 일반빈도/문서다양성 가중치로 과대평가 가능 (점수={score[0] if score else None}). '
                      f'원본 분류({cat[0] if cat else None})는 변경하지 않음', cat[0] if cat else ''))

    for phrase in CFG['article_preposition_examples_not_to_remove']:
        row = con.execute(
            "SELECT id, confirmed FROM s7.chunks WHERE phrase=? LIMIT 1", (phrase,)).fetchone()
        rows.append((_id('warn', phrase), row[0] if row else phrase, phrase,
                      '관사/전치사 포함 표현 - 저가치 패턴이라는 이유로 일괄 제거 금지, 독립적 학습가치와 문법구성을 분리 판단해야 함',
                      'kept' if row and row[1] else 'not_in_stage7_chunks'))

    out_con.executemany('INSERT OR REPLACE INTO stage7b_residual_warnings VALUES (?,?,?,?,?)', rows)
    out_con.commit()
    return {'warnings_added': len(rows)}


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    rep = run(con, out_con)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
