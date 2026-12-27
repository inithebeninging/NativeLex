#!/usr/bin/env python3
"""Replaces the survey's estimates with real pipeline counts for every word whose batch cards exist
(stage10/scripts/expansion_batch.py cards), in the three gap exports:

  missing_examples.json      currentExamples  = examples on the built card (Stage7 public selection)
  missing_collocations.json  currentCollocations = Stage7 collocations on the card
  missing_distractors.json   currentDistractors  = safe semantic Stage8 distractors for the word

A measured word is listed when its real count is under the threshold, whether or not the survey
flagged it; `measured` says where each count comes from ('pipeline' or 'survey_estimate').
Order stays C2 -> C1 -> B2, then general frequency.

    python3 refresh_expansion_gaps.py
"""
import json
from pathlib import Path

EXP = Path(__file__).resolve().parent.parent / 'data' / 'expansion'
NEED_EXAMPLES, MIN_COLLOC, MIN_DISTRACTORS = 20, 3, 3
SAFE = {'distractor_candidate'}  # = stage10 distractorSelector SAFE_STATUSES
LEVEL_ORDER = {'C2': 0, 'C1': 1, 'B2': 2}


def main():
    measured = {}
    for wl in sorted((EXP / 'batches').glob('b*/wordlist.json')):
        cards_path = wl.parent / 'cards.json'
        if not cards_path.exists():
            continue
        bundle = json.loads(cards_path.read_text())
        for w in json.loads(wl.read_text())['words']:
            c = bundle['cards'].get(w['headwordId'])
            if not c:
                continue
            ds = bundle['distractors'].get(w['headwordId'], [])
            measured[w['spelling']] = dict(
                batch=wl.parent.name,
                examples=len(c['usage']['examples']),
                collocations=len(c['usage']['collocations']),
                distractors=sum(1 for d in ds if d['kind'] == 'semantic' and d['status'] in SAFE),
            )
    selection = {w['spelling']: w for w in json.loads((EXP / 'expansion500_selection.json').read_text())['words']}
    specs = [
        ('missing_examples.json', 'examples', NEED_EXAMPLES, 'currentExamples'),
        ('missing_collocations.json', 'collocations', MIN_COLLOC, 'currentCollocations'),
        ('missing_distractors.json', 'distractors', MIN_DISTRACTORS, 'currentDistractors'),
    ]
    report = {}
    for name, key, need, field in specs:
        doc = json.loads((EXP / name).read_text())
        items = {i['word']: i for i in doc['items'] if i['word'] not in measured}
        for i in items.values():
            i['measured'] = 'survey_estimate'
        for sp, m in measured.items():
            if m[key] < need:
                w = selection.get(sp, {})
                items[sp] = dict(word=sp, level=w.get('level'), pos=w.get('pos'), inSelection=sp in selection,
                                 batch=m['batch'], **{field: m[key]}, measured='pipeline')
        rank = {sp: (selection.get(sp) or {}).get('ngslRank') or 10**6 for sp in items}
        ordered = sorted(items.values(), key=lambda i: (LEVEL_ORDER.get(i['level'], 3), not i['inSelection'], rank.get(i['word'], 10**6), i['word']))
        doc.update(count=len(ordered), items=ordered,
                   note=f'{field}: real pipeline count for words in built batches (measured=pipeline), survey estimate otherwise.')
        (EXP / name).write_text(json.dumps(doc, indent=2, ensure_ascii=False))
        report[name] = dict(total=len(ordered), inSelection=sum(1 for i in ordered if i['inSelection']),
                            measuredInSelection=sum(1 for i in ordered if i['measured'] == 'pipeline'))
    report['wordsMeasured'] = len(measured)
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
