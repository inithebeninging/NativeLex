#!/usr/bin/env python3
"""Stage 14: lists the senses with too few context examples, for writing new editorial examples
("edx") outside the pipeline (e.g. with an LLM), then putting them back with apply_edx_requests.py.

For each sense with at most --max-existing examples it writes the word, the sense (gloss,
WordNet definition, register, collocations), its current examples, the forms an example must
contain, and where the sense is authored:
  - Core220 words:   data/automation/core220_authored/bNN.json  (word index, sense index)
  - Expansion words: data/expansion/batches/bNN/authored.json    (word index, sense index)
  - Pilot words:     data/enrichment/<file>.json itself (no compact source; edited in place)

    python3 export_edx_requests.py                    # -> data/edx_fill/edx_requests.json
    python3 export_edx_requests.py --max-existing 3 --target 5
    python3 export_edx_requests.py --sense-ids-file ids.txt --out data/edx_fill/x.json   # chosen senses only
"""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ENRICHMENT_DIR = HERE.parent / 'data' / 'enrichment'
CORE220_AUTHORED = HERE.parent / 'data' / 'automation' / 'core220_authored'
EXPANSION_BATCHES = HERE.parent / 'data' / 'expansion' / 'batches'
BUNDLE = ROOT / 'stage10' / 'data' / 'nativelex_bundle.json'
OUT = HERE.parent / 'data' / 'edx_fill' / 'edx_requests.json'


def authored_source(enrichment_file: Path):
    """The compact authored file an enrichment file is built from, or None (pilot files)."""
    name = enrichment_file.stem
    if name.startswith('core220_'):
        return CORE220_AUTHORED / f"{name.split('_', 1)[1]}.json"
    if name.startswith('expansion_'):
        return EXPANSION_BATCHES / name.split('_', 1)[1] / 'authored.json'
    return None


def locate(authored, spelling, gloss):
    """(word index, sense index) of the authored sense with this spelling and gloss."""
    for wi, w in enumerate(authored):
        if w['w'] != spelling:
            continue
        for si, s in enumerate(w['s']):
            if s.get('g') == gloss:
                return wi, si
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--max-existing', type=int, default=2, help='senses with at most this many examples')
    ap.add_argument('--target', type=int, default=5, help='examples a sense should end up with')
    ap.add_argument('--sense-ids-file', type=Path, help='only these senses (one senseId per line), whatever their count')
    ap.add_argument('--out', type=Path, default=OUT)
    args = ap.parse_args()
    only = {l.strip() for l in args.sense_ids_file.read_text().splitlines() if l.strip()} if args.sense_ids_file else None
    out_path = args.out if args.out.is_absolute() else Path.cwd() / args.out

    cards = json.loads(BUNDLE.read_text())['cards']
    items, problems = [], []
    for f in sorted(ENRICHMENT_DIR.glob('*.json')):
        data = json.loads(f.read_text())
        if 'words' not in data:
            continue
        src = authored_source(f)
        authored = json.loads(src.read_text()) if src else None
        for w in data['words']:
            card = cards.get(w['headwordId'])
            spelling = card['word']['spelling'] if card else w.get('spelling', '')
            forms = sorted({spelling, *[i['spelling'] for i in card['word']['inflections_and_derivatives']]} if card else {spelling})
            for pos_in_word, s in enumerate(w['coreSenses']):
                ex = s['contextExamples']
                if only is not None:
                    if s['senseId'] not in only or len(ex) >= args.target:
                        continue
                elif len(ex) > args.max_existing:
                    continue
                if authored is not None:
                    loc = locate(authored, spelling, s['coreGlossShort'])
                    if loc is None:
                        problems.append(f"{spelling} / {s['coreGlossShort']}: not found in {src.relative_to(ROOT)}")
                        continue
                    source = {'kind': 'authored', 'file': str(src.relative_to(ROOT)), 'wordIndex': loc[0], 'senseIndex': loc[1]}
                else:
                    source = {'kind': 'enrichment', 'file': str(f.relative_to(ROOT)), 'senseIndex': pos_in_word}
                items.append({
                    'senseId': s['senseId'],
                    'headwordId': w['headwordId'],
                    'word': spelling,
                    'pos': s.get('pos'),
                    'tier': s.get('tier'),
                    'gloss': s['coreGlossShort'],
                    'definition': s.get('sourceDefinition'),
                    'register': s.get('register'),
                    'nuance': s.get('nuance'),
                    'collocations': [c['phrase'] for c in s.get('naturalCollocations', [])],
                    'existingCount': len(ex),
                    'existingExamples': [e['text'] for e in ex],
                    'needed': max(0, args.target - len(ex)),
                    'mustContainOneOf': forms,
                    'source': source,
                    'edx': [],
                })

    items.sort(key=lambda x: (x['existingCount'], x['word'], x['senseId']))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({
        'instructions': (
            'Fill "edx" for each item with "needed" new example sentences, as [sentence, note] pairs. '
            'Each sentence: one natural English sentence that uses the word in THIS sense (see gloss and '
            'definition), contains one of mustContainOneOf, and preferably uses one of the collocations. '
            'No blank marks, no quotes around the sentence, not a copy of an existing example. '
            '5-35 words, exactly one sentence ending with . ! or ?. '
            'The note (at least 20 characters) says how the sentence shows the sense (e.g. "collocation rob a bank: money-institution sense"). '
            'Leave every other field unchanged.'),
        'maxExisting': args.max_existing,
        'target': args.target,
        'count': len(items),
        'items': items,
    }, ensure_ascii=False, indent=2) + '\n')
    print(f'{len(items)} sense(s) -> {out_path}')
    by_kind = {}
    for it in items:
        by_kind[it['source']['kind']] = by_kind.get(it['source']['kind'], 0) + 1
    print('by source:', by_kind, '| needed sentences:', sum(it['needed'] for it in items))
    for p in problems:
        print('PROBLEM', p)


if __name__ == '__main__':
    main()
