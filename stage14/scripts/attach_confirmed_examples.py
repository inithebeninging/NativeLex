#!/usr/bin/env python3
"""Stage 14: add real corpus examples to each enriched sense from the card's own examples.

A card example qualifies for a sense when Stage7's sense disambiguation assigned that sentence to
exactly that sense (example.sense_id == senseId) with status 'confirmed', or 'sense_candidates'
(both disambiguation methods agreed on it, margin below the confirm bar), and the sentence
contains the word. Confirmed sentences are added first. Authored examples are kept first and unchanged; qualifying card
examples are appended until the sense has MAX_PER_SENSE. Re-running replaces only the examples
this script added (recognised by their note), so it is safe to run after every bundle rebuild.

    python3 attach_confirmed_examples.py
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUNDLE = ROOT / 'stage10/data/nativelex_bundle.json'
ENRICHMENT_DIR = ROOT / 'stage14/data/enrichment'
MAX_PER_SENSE = 10
NOTE = 'Real corpus sentence: Stage7 sense disambiguation confirmed it for this sense.'
NOTE_AGREED = 'Real corpus sentence: both Stage7 sense-disambiguation methods matched it to this sense.'
STATUS_ORDER = {'confirmed': 0, 'sense_candidates': 1}


def forms_of(card):
    return {card['word']['spelling'].lower(), *[i['spelling'].lower() for i in card['word']['inflections_and_derivatives']]}


def main():
    cards = json.loads(BUNDLE.read_text())['cards']
    report = dict(files=0, senses=0, senses_extended=0, added=0)
    for path in sorted(ENRICHMENT_DIR.glob('*.json')):
        data = json.loads(path.read_text())
        words = data['words'] if isinstance(data, dict) and 'words' in data else data
        changed = False
        for w in words:
            card = cards.get(w['headwordId'])
            if not card:
                continue
            forms = forms_of(card)
            for sense in w['coreSenses']:
                report['senses'] += 1
                kept = [e for e in sense['contextExamples'] if e.get('note') not in (NOTE, NOTE_AGREED)]
                seen = {e['text'].strip().lower() for e in kept}
                added = 0
                pool = sorted((ex for ex in card['usage']['examples'] if ex.get('sense_status') in STATUS_ORDER),
                              key=lambda ex: STATUS_ORDER[ex['sense_status']])
                for ex in pool:
                    if len(kept) >= MAX_PER_SENSE:
                        break
                    text = (ex.get('text') or '').strip()
                    if ex.get('sense_id') != sense['senseId'] or not text:
                        continue
                    if text.lower() in seen or not (forms & set(re.findall(r"[a-z]+", text.lower()))):
                        continue
                    kept.append(dict(text=text, note=NOTE if ex['sense_status'] == 'confirmed' else NOTE_AGREED, source='corpus'))
                    seen.add(text.lower())
                    added += 1
                if kept != sense['contextExamples']:
                    sense['contextExamples'] = kept
                    changed = True
                report['added'] += added
                report['senses_extended'] += bool(added)
        if changed:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2))
            report['files'] += 1
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
