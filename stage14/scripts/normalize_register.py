#!/usr/bin/env python3
"""Stage 14: normalize every sense's register tags to the 6-tag set
    neutral | formal | informal | official | academic | literature

Mapping from the older tags:
    neutral / formal / informal      -> unchanged
    legal_or_official                -> official
    medical_or_technical             -> academic
    journalistic                     -> formal
    literary_or_academic             -> academic if the word is on an academic word list
                                        (AWL or NAWL, NativeLex_Lists/words_unique.csv),
                                        otherwise formal (the corpus cannot tell literary use
                                        apart, and words like "ubiquitous" are not literary)
    literature                       -> formal (output of the earlier version of this rule;
                                        the tag stays valid for content that sets it later)

It edits the SOURCE files (core220 authored b0*.json and the hand-written pilot batch files),
then the built core220_*.json are refreshed by build_core220_enrichment.py. Idempotent.

    python3 normalize_register.py
"""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
AUTHORED = ROOT / 'stage14/data/automation/core220_authored'
ENRICHMENT = ROOT / 'stage14/data/enrichment'
WORD_LISTS = ROOT / 'NativeLex_Lists/words_unique.csv'

REGISTERS = ('neutral', 'formal', 'informal', 'official', 'academic', 'literature')
DIRECT = {'legal_or_official': 'official', 'medical_or_technical': 'academic', 'journalistic': 'formal'}


def academic_words():
    with WORD_LISTS.open(encoding='utf-8-sig') as f:
        return {r['headword'].strip().lower() for r in csv.DictReader(f)}


def normalize(tags, spelling, academic):
    out = []
    for t in tags:
        if t in REGISTERS and t != 'literature':
            n = t
        elif t in DIRECT:
            n = DIRECT[t]
        elif t == 'literary_or_academic':
            n = 'academic' if spelling.lower() in academic else 'formal'
        elif t == 'literature':
            n = 'formal'
        else:
            raise SystemExit(f'unknown register tag {t!r} on {spelling}')
        if n not in out:
            out.append(n)
    return out


def main():
    academic = academic_words()
    changes = {}

    def note(old, new):
        if old != new:
            key = f"{'+'.join(old)} -> {'+'.join(new)}"
            changes[key] = changes.get(key, 0) + 1

    for path in sorted(AUTHORED.glob('b*.json')):
        words = json.loads(path.read_text())
        for w in words:
            for s in w['s']:
                new = normalize(s['r'], w['w'], academic)
                note(s['r'], new)
                s['r'] = new
        path.write_text(json.dumps(words, ensure_ascii=False, indent=0))

    for path in sorted(ENRICHMENT.glob('*.json')):
        if path.name.startswith('core220_'):
            continue  # generated from AUTHORED by build_core220_enrichment.py
        data = json.loads(path.read_text())
        for w in data['words']:
            for s in w['coreSenses']:
                new = normalize(s['register'], w['spelling'], academic)
                note(s['register'], new)
                s['register'] = new
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2))

    print(json.dumps(changes, indent=1))


if __name__ == '__main__':
    main()
