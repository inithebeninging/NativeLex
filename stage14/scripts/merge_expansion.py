#!/usr/bin/env python3
"""Stage 14: merge the 500-word expansion (stage14/data/expansion/batches/bNN) into the app content.

1. Writes stage10/data/nativelex_bundle.json = core220_bundle.json + the expansion cards of every
   word that has authored enrichment (cards and Stage8 distractors from batches/bNN/cards.json).
   core220_bundle.json itself is not changed.
2. Copies each batch's enrichment.json to stage14/data/enrichment/expansion_bNN.json, so
   attach_confirmed_examples.py, tag_levels.py and build_curriculum_order.py pick them up.

Run after build_expansion_enrichment.py for every batch, then:
attach_confirmed_examples.py -> tag_levels.py -> build_curriculum_order.py -> stage13 prepare_assets.mjs.

    python3 merge_expansion.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / 'stage10/data/core220_bundle.json'
OUT = ROOT / 'stage10/data/nativelex_bundle.json'
BATCHES = ROOT / 'stage14/data/expansion/batches'
ENRICHMENT = ROOT / 'stage14/data/enrichment'


def main():
    bundle = json.loads(CORE.read_text())
    added, copied = 0, 0
    for d in sorted(BATCHES.glob('b[0-9][0-9]')):
        enr_path = d / 'enrichment.json'
        if not enr_path.exists():
            continue
        enr = json.loads(enr_path.read_text())
        cards = json.loads((d / 'cards.json').read_text())
        for w in enr['words']:
            h = w['headwordId']
            if h in bundle['cards']:
                raise SystemExit(f'{w["spelling"]} is already in the core bundle')
            bundle['cards'][h] = cards['cards'][h]
            bundle['distractors'][h] = cards['distractors'].get(h, [])
            added += 1
        (ENRICHMENT / f'expansion_{d.name}.json').write_text(json.dumps(enr, ensure_ascii=False, indent=1))
        copied += 1
    bundle['word_count'] = len(bundle['cards'])
    bundle['expansion500'] = dict(source='stage14/data/expansion/batches', added=added)
    OUT.write_text(json.dumps(bundle, ensure_ascii=False))
    print(json.dumps(dict(words=bundle['word_count'], added=added, enrichmentFiles=copied, out=str(OUT.relative_to(ROOT)))))


if __name__ == '__main__':
    main()
