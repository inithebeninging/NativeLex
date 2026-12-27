"""Stage 9 section 10/4: lightweight public content manifest + actual/extrapolated storage
measurements + the editorial task reduction report (section 4's required reduction-rate
measurement)."""
import gzip
import json

import connect

OUT = connect.ROOT9 / 'output'
EXCLUDED = connect.CFG['lightweight_export_exclusions']


def public_manifest(out_con):
    """What actually ships to the app -- IDs and derived text only, never raw dictionaries,
    corpus, vectors, or full relation candidate tables."""
    pilot = out_con.execute("SELECT headword_id, spelling FROM cards WHERE phase='pilot_50'").fetchall()
    beta = out_con.execute("SELECT headword_id, spelling FROM cards WHERE phase='beta_600'").fetchall()
    manifest = {
        'schema_version': connect.CFG['card_schema_version'],
        'excluded_from_shipped_content': EXCLUDED,
        'pilot_50': {'word_count': len(pilot), 'file': 'pilot_50_cards.json.gz'},
        'beta_600_preview': {'word_count': len(beta), 'note': '검증용 - 최종 확정 아님, 웹앱 배포 대상 아님'},
        'content_included': ['headword_id', 'spelling', 'pronunciation', 'pos', 'definitions(ID-linked)',
                               'public_examples(sentence_id 참조)', 'collocations(실증 근거 있는 것만)',
                               'chunks(confirmed=1만)', 'synonym/antonym(ID)', 'confusion_pairs(ID)'],
        'content_excluded_reason': 'full dictionaries/corpus/embeddings/raw relation candidates are '
                                     'Stage5B/6/6B/7/8 internal analysis assets, not learner-facing content'
    }
    path = OUT / 'public_content_manifest.json'
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    return manifest


def storage_report(out_con):
    pilot_path = OUT / 'pilot_50_cards.json'
    pilot_gz = OUT / 'pilot_50_cards.json.gz'
    pilot_bytes = pilot_path.stat().st_size if pilot_path.exists() else 0
    pilot_gz_bytes = pilot_gz.stat().st_size if pilot_gz.exists() else 0

    beta_rows = out_con.execute("SELECT card_json FROM cards WHERE phase='beta_600'").fetchall()
    beta_json = json.dumps([json.loads(r[0]) for r in beta_rows], ensure_ascii=False, default=str)
    beta_bytes = len(beta_json.encode('utf-8'))
    beta_gz_bytes = len(gzip.compress(beta_json.encode('utf-8')))

    per_word_avg_bytes = pilot_bytes / 50
    per_word_avg_gz_bytes = pilot_gz_bytes / 50
    estimated_20000_bytes = per_word_avg_bytes * 20000
    estimated_20000_gz_bytes = per_word_avg_gz_bytes * 20000

    report = {
        'pilot_50_measured': {'json_bytes': pilot_bytes, 'gz_bytes': pilot_gz_bytes,
                                 'per_word_avg_bytes': round(per_word_avg_bytes, 1)},
        'beta_600_measured': {'json_bytes': beta_bytes, 'gz_bytes': beta_gz_bytes,
                                 'per_word_avg_bytes': round(beta_bytes / max(1, len(beta_rows)), 1),
                                 'note': 'Beta600은 Stage7 예시/콜로케이션 커버리지가 낮아(129/600 단어만 실제 예문 보유) '
                                          'Pilot50 대비 단어당 평균 용량이 더 작음 - 완성도 차이 반영'},
        'extrapolated_20000_words': {
            'estimated_json_bytes': round(estimated_20000_bytes),
            'estimated_gz_bytes': round(estimated_20000_gz_bytes),
            'estimated_gz_mb': round(estimated_20000_gz_bytes / 1e6, 1),
            'method': 'Pilot50 완성형 단어당 평균 용량 x 20,000 (Beta600처럼 예문 커버리지가 낮은 단어가 섞이면 실제로는 더 작을 수 있음)'
        },
        'stage9_sqlite_bytes': (OUT / 'stage9.sqlite').stat().st_size if (OUT / 'stage9.sqlite').exists() else 0
    }
    path = OUT / 'storage_report.json'
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    return report


def editorial_reduction_report(out_con):
    total = out_con.execute('SELECT COUNT(*) FROM editorial_tasks').fetchone()[0]
    resolved = out_con.execute(
        "SELECT COUNT(*) FROM editorial_tasks WHERE status IN ('resolved_by_rule','resolved_by_dedup')"
    ).fetchone()[0]
    needs = total - resolved
    by_phase = dict(out_con.execute(
        "SELECT phase, COUNT(*) FROM editorial_tasks WHERE status='needs_editorial' GROUP BY phase"))
    report = {
        'stage8_original_total': total,
        'resolved_by_rule_or_dedup': resolved,
        'reduction_rate': round(resolved / total, 4) if total else None,
        'remaining_needs_editorial': needs,
        'needs_editorial_by_phase': by_phase,
        'ai_edit_requests_actually_packaged': out_con.execute('SELECT COUNT(*) FROM ai_edit_requests').fetchone()[0]
    }
    path = OUT / 'editorial_task_reduction_report.json'
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    return report


def run():
    import sqlite3
    out_con = sqlite3.connect(OUT / 'stage9.sqlite')
    m = public_manifest(out_con)
    s = storage_report(out_con)
    e = editorial_reduction_report(out_con)
    out_con.close()
    return {'manifest': m, 'storage': s, 'editorial_reduction': e}


if __name__ == '__main__':
    print(json.dumps(run(), ensure_ascii=False, indent=2, default=str))
