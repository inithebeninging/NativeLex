#!/usr/bin/env python3
"""Stage 14: puts the editorial examples written into data/edx_fill/edx_requests.json (see
export_edx_requests.py) back where each sense is authored.

  - authored senses: appended to the sense's "edx" list in the compact authored file
  - pilot senses (no compact source): appended to contextExamples in the enrichment file,
    with source "editorial"

Every sentence is checked first; nothing is written if any check fails. Sentences already present
are skipped, so re-running is safe. Without --write it only checks and reports.

    python3 apply_edx_requests.py            # check only
    python3 apply_edx_requests.py --write    # check, then write
    python3 apply_edx_requests.py --file path/to/filled.json --write

Then rebuild (see the rebuild order printed at the end).
"""
import argparse
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEFAULT = HERE.parent / 'data' / 'edx_fill' / 'edx_requests.json'
MIN_NOTE = 20


def norm(t):
    return re.sub(r'\s+', ' ', t.lower().replace('’', "'").replace('“', '"').replace('”', '"')).strip().rstrip('.!?')


def check_sentence(text, note, forms):
    errs = []
    if not isinstance(text, str) or not text.strip():
        return ['empty sentence']
    t = text.strip()
    if '__' in t:
        errs.append('has a blank mark')
    if not any(re.search(r'\b' + re.escape(f) + r'\b', t, re.I) for f in forms):
        errs.append(f'contains none of {forms}')
    if re.search(r'[.!?]["”’)\]]*\s+\S', t):
        errs.append('more than one sentence')
    if not re.search(r'[.!?]["”’)\]]*$', t):
        errs.append('does not end with . ! or ?')
    n = len(t.split())
    if n < 5 or n > 35:
        errs.append(f'{n} words (want 5-35)')
    if not isinstance(note, str) or len(note.strip()) < MIN_NOTE:
        errs.append(f'note shorter than {MIN_NOTE} characters')
    return errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', type=Path, default=DEFAULT)
    ap.add_argument('--write', action='store_true')
    args = ap.parse_args()

    items = json.loads(args.file.read_text())['items']
    files = {}

    indents = {}

    def load(rel):
        if rel not in files:
            raw = (ROOT / rel).read_text()
            files[rel] = json.loads(raw)
            # Keep the file's own indentation so only the new lines show up in a diff.
            second = raw.split('\n', 2)[1] if raw.count('\n') >= 2 else ''
            indents[rel] = len(second) - len(second.lstrip(' '))
        return files[rel]

    errors, planned, skipped, empty = [], [], 0, 0
    for it in items:
        label = f"{it['word']} / {it['gloss'][:40]}"
        pairs = it.get('edx') or []
        if not pairs:
            empty += 1
            continue
        src = it['source']
        data = load(src['file'])
        # The target must still be the same sense (files may have changed since the export).
        if src['kind'] == 'authored':
            try:
                w = data[src['wordIndex']]
                sense = w['s'][src['senseIndex']]
            except (IndexError, KeyError):
                errors.append(f'{label}: source position no longer exists'); continue
            if w['w'] != it['word'] or sense.get('g') != it['gloss']:
                errors.append(f'{label}: source position now holds another sense; export again'); continue
            existing = [p[0] for p in sense.get('edx', [])]
        else:
            w = next((x for x in data['words'] if x['headwordId'] == it['headwordId']), None)
            sense = w['coreSenses'][src['senseIndex']] if w and src['senseIndex'] < len(w['coreSenses']) else None
            if not sense or sense['senseId'] != it['senseId']:
                errors.append(f'{label}: sense not found in {src["file"]}; export again'); continue
            existing = [e['text'] for e in sense['contextExamples']]
        seen = {norm(t) for t in existing + it.get('existingExamples', [])}
        for pair in pairs:
            if not (isinstance(pair, list) and len(pair) == 2):
                errors.append(f'{label}: edx entry must be [sentence, note]: {pair!r}'); continue
            text, note = pair
            errs = check_sentence(text, note, it['mustContainOneOf'])
            if errs:
                errors.append(f'{label}: "{str(text)[:60]}" -- {"; ".join(errs)}'); continue
            if norm(text) in seen:
                skipped += 1; continue
            seen.add(norm(text))
            planned.append((src, sense, text.strip(), note.strip()))

    print(f'items: {len(items)} | filled: {len(items) - empty} | new sentences: {len(planned)} | already present: {skipped}')
    if errors:
        print(f'{len(errors)} problem(s), nothing written:')
        for e in errors:
            print('  ', e)
        raise SystemExit(1)
    if not args.write:
        print('check only -- run with --write to apply')
        return
    touched = set()
    for src, sense, text, note in planned:
        if src['kind'] == 'authored':
            sense.setdefault('edx', []).append([text, note])
        else:
            sense['contextExamples'].append({'text': text, 'note': note, 'source': 'editorial'})
        touched.add(src['file'])
    for rel in sorted(touched):
        raw_end = '\n' if (ROOT / rel).read_text().endswith('\n') else ''
        (ROOT / rel).write_text(json.dumps(files[rel], ensure_ascii=False, indent=indents[rel]) + raw_end)
        print('wrote', rel)
    print("""
Rebuild (from the repo root):
  python3 stage14/scripts/build_core220_enrichment.py                      # if a core220_authored file changed
  for b in <changed batches>; do python3 stage14/scripts/build_expansion_enrichment.py --batch $b; done
  python3 stage14/scripts/merge_expansion.py                               # if an expansion batch changed
  python3 stage14/scripts/attach_confirmed_examples.py
  stage7/venv/bin/python stage14/scripts/tag_levels.py
  python3 stage14/scripts/build_curriculum_order.py
  (cd stage13 && node scripts/prepare_assets.mjs)""")



if __name__ == '__main__':
    main()
