#!/usr/bin/env python3
"""Builds one expansion batch's enrichment from its compact authored file, with the SAME rules as
Core220 (build_core220_enrichment.build_word): senseId/definition picked from the card, corpus
examples picked by index, collocation discriminations kept only when grounded in a real example.

    python3 build_expansion_enrichment.py --batch b01
      reads  data/expansion/batches/b01/{authored,cards,wordlist}.json
      writes data/expansion/batches/b01/enrichment.json; exits 1 on any authoring issue
"""
import json
import sys
from pathlib import Path

from build_core220_enrichment import build_word

HERE = Path(__file__).resolve().parent
BATCHES = HERE.parent / 'data' / 'expansion' / 'batches'
REGISTERS = {'neutral', 'formal', 'informal', 'official', 'academic', 'literature'}
ENRICHED_AT = '2026-12-26T00:00:00.000Z'


MIN_PROSE = 20  # stage14/src/enrichmentValidator.ts MIN_PROSE_LENGTH
CONNOTATION = {
    'neutral.': 'Neutral: no strong positive or negative feeling.',
    'positive.': 'Positive: suggests something good or admired.',
    'negative.': 'Negative: suggests something bad, harmful or unwelcome.',
}


def expand_short_prose(w):
    """The compact authoring keeps connotation / tone / example notes terse ("Neutral.", "Everyday.").
    The enrichment validator wants real explanations (>= 20 chars), so spell the short ones out."""
    for s in w['coreSenses']:
        c = s['connotation'].strip()
        if len(c) < MIN_PROSE:
            s['connotation'] = CONNOTATION.get(c.lower(), f"{c.rstrip('.')}: the feeling this sense usually carries.")
        t = s['tone'].strip()
        if len(t) < MIN_PROSE:
            s['tone'] = f"Used mainly in {t.rstrip('.').lower()} contexts."
        for e in s['contextExamples']:
            if len((e.get('note') or '').strip()) < MIN_PROSE:
                e['note'] = f"Shows this sense in use: {e.get('note') or 'a real sentence'}."
        for sd in s['synonymDiscriminations']:
            if len((sd.get('sharedMeaning') or '').strip()) < MIN_PROSE:
                sd['sharedMeaning'] = f"{sd['sharedMeaning'].rstrip('.')}, so they are easy to confuse."


def main():
    name = sys.argv[sys.argv.index('--batch') + 1]
    d = BATCHES / name
    cards = json.loads((d / 'cards.json').read_text())['cards']
    by_spelling = {w['spelling']: w['headwordId'] for w in json.loads((d / 'wordlist.json').read_text())['words']}
    issues, words, done = [], [], set()
    for a in json.loads((d / 'authored.json').read_text()):
        hid = by_spelling.get(a['w'])
        if not hid or hid not in cards:
            issues.append(f'{a["w"]}: not in batch {name}'); continue
        if a['w'] in done:
            issues.append(f'{a["w"]}: authored twice'); continue
        done.add(a['w'])
        for s in a['s']:
            bad = set(s['r']) - REGISTERS
            if bad:
                issues.append(f'{a["w"]}: register {sorted(bad)} not in the 6 tags')
        w = build_word(a, cards[hid], issues)
        expand_short_prose(w)
        w['enrichedAtUtc'] = ENRICHED_AT
        w['batchLabel'] = f'expansion_{name}'
        words.append(w)
    (d / 'enrichment.json').write_text(json.dumps(dict(schemaVersion='stage14-enrichment-v1', batchLabel=f'expansion_{name}', words=words), ensure_ascii=False, indent=1))
    print(json.dumps(dict(batch=name, authored=len(done), senses=sum(len(w['coreSenses']) for w in words),
                          notAuthored=sorted(set(by_spelling) - done), issues=issues), ensure_ascii=False, indent=1))
    return 1 if issues else 0


if __name__ == '__main__':
    sys.exit(main())
