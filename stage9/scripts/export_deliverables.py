import csv
import gzip
import json
from pathlib import Path

import connect

OUT = connect.ROOT9 / 'output'
REP_WORDS = ['mitigate', 'bear', 'running', 'complement', 'ephemeral', 'stationary', 'elicit',
             'principal', 'notwithstanding', 'table']


def export_pilot50_cards(out_con):
    rows = out_con.execute("SELECT headword_id, spelling, card_json FROM cards WHERE phase='pilot_50'").fetchall()
    cards = {sp: json.loads(cj) for hid, sp, cj in rows}
    path = OUT / 'pilot_50_cards.json'
    path.write_text(json.dumps(cards, ensure_ascii=False, default=str))
    gz_path = OUT / 'pilot_50_cards.json.gz'
    with gzip.open(gz_path, 'wt', encoding='utf-8') as f:
        json.dump(cards, f, ensure_ascii=False, default=str)
    return len(cards), path.stat().st_size, gz_path.stat().st_size


def export_pilot50_coverage(out_con):
    rows = out_con.execute("SELECT spelling, completeness_json FROM cards WHERE phase='pilot_50'").fetchall()
    path = OUT / 'pilot_50_content_coverage.csv'
    fields = ['has_definition', 'has_pronunciation', 'example_count', 'has_collocation', 'has_chunk',
               'has_semantic_relation', 'has_spelling_confusion', 'has_pronunciation_confusion',
               'has_nuance', 'distribution_rights']
    with open(path, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['spelling'] + fields + ['question_ready_types'])
        for sp, cj in rows:
            c = json.loads(cj)
            w.writerow([sp] + [c[f] for f in fields] + ['|'.join(c['question_ready_types'])])
    return len(rows)


def export_representative_10(out_con):
    path = OUT / 'representative_cards_10.md'
    lines = ['# NativeLex Pilot50 대표 학습 카드 10개\n']
    for w in REP_WORDS:
        row = out_con.execute("SELECT card_json, completeness_json FROM cards WHERE spelling=? AND phase='pilot_50'",
                               (w,)).fetchone()
        if not row:
            lines.append(f'\n## {w}\n\n(카드 없음)\n')
            continue
        card = json.loads(row[0])
        comp = json.loads(row[1])
        lines.append(f"\n## {w}\n")
        lines.append(f"- 발음(ARPAbet): {card['word']['us_pronunciation_arpabet']}")
        lines.append(f"- 품사: {', '.join(card['word']['pos_list'])}")
        lines.append(f"- 의미 수: {len(card['senses'])}")
        if card['senses']:
            s0 = card['senses'][0]
            lines.append(f"- 대표 정의: {s0['english_definition']} (상태: {s0['verification_status']})")
        lines.append(f"- 예문 수: {comp['example_count']} (공개배포가능)")
        if card['usage']['examples']:
            lines.append(f"  - 예시: \"{card['usage']['examples'][0]['text']}\"")
        lines.append(f"- 콜로케이션: {len(card['usage']['collocations'])}건")
        if card['usage']['collocations']:
            c0 = card['usage']['collocations'][0]
            lines.append(f"  - 예: {c0['head']} + {c0['dependent']} ({c0['pattern_type']}, logDice={c0['logdice']})")
        lines.append(f"- 유의어/반의어: 유의어 {len(card['contrast']['synonyms'])}건, 반의어 {len(card['contrast']['antonyms'])}건")
        lines.append(f"- 철자 혼동: {len(card['contrast']['spelling_confusables'])}건, "
                      f"발음 혼동: {len(card['contrast']['pronunciation_confusables'])}건")
        lines.append(f"- 뉘앙스 데이터: {'있음' if comp['has_nuance'] else '없음(needs_editorial)'}")
        lines.append(f"- 문제생성 준비 유형: {', '.join(comp['question_ready_types'])}")
    path.write_text('\n'.join(lines), encoding='utf-8')
    return path


def run():
    import sqlite3
    out_con = sqlite3.connect(OUT / 'stage9.sqlite')
    n_cards, size_json, size_gz = export_pilot50_cards(out_con)
    n_cov = export_pilot50_coverage(out_con)
    rep_path = export_representative_10(out_con)
    out_con.close()
    return {'pilot_50_cards_count': n_cards, 'pilot_50_cards_json_bytes': size_json,
            'pilot_50_cards_json_gz_bytes': size_gz, 'pilot_50_content_coverage_rows': n_cov,
            'representative_cards_10': str(rep_path)}


if __name__ == '__main__':
    print(json.dumps(run(), ensure_ascii=False, indent=2))
