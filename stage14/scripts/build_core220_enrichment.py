#!/usr/bin/env python3
"""Builds Stage14 enrichment batch files for the Core220 extension words from compact authored
files (data/automation/core220_authored/*.json).

The compact files hold only the judgment fields (gloss, register, connotation, tone, nuance,
discriminations, which real example fits which sense). Everything that must stay grounded is
copied here from the real Core220 bundle, never typed by hand:
  - senseId and sourceDefinition: picked by index from the card's WordNet senses ("i").
  - corpus contextExamples: picked by index from the card's real example sentences ("ex").
  - naturalCollocations source: 'corpus' when the phrase occurs in a real example of the word or
    matches a Stage7 collocation, otherwise 'editorial'.

Compact format, one object per word:
  {"w": spelling, "x": excludedSenseRationale,
   "s": [{"i": senseIndex or "pos:definition text", "g": gloss, "r": [register], "c": connotation, "t": tone, "n": nuance,
          "col": [phrase], "ex": [[exampleIndex, note]], "edx": [[editorialSentence, note]],
          "d": [{"o": other, "sh": shared, "di": distinction, "ec": [targetSent, otherSent],
                 "b": "gram"|"sem"|"reg"|"imp", "r": rationale,
                 "bf": [blankedSentence, correctSpelling]          # gram/sem
                 "sc": [scenario, correctSpelling, whyCorrect]      # reg/imp
                 "ad": [extra distractors]}],
          "cd": [[correctPhrase, wrongPhrase, whyWrong]], "gn": optional groundingNotes}]}

    python3 build_core220_enrichment.py      # writes data/enrichment/core220_*.json, prints issues
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
BUNDLE = ROOT / 'stage10' / 'data' / 'core220_bundle.json'
WORDLIST = ROOT / 'stage10' / 'config' / 'core220_extension_wordlist.json'
AUTHORED = HERE.parent / 'data' / 'automation' / 'core220_authored'
OUT_DIR = HERE.parent / 'data' / 'enrichment'
BASIS = {'gram': 'grammatical_constraint', 'sem': 'semantic_incompatibility',
         'reg': 'register_or_frequency', 'imp': 'speaker_intent_or_impression'}


def forms_of(card):
    forms = {card['word']['spelling'].lower()}
    forms |= {i['spelling'].lower() for i in card['word']['inflections_and_derivatives']}
    return forms


def has_form(text, forms):
    toks = re.findall(r'[a-z]+', text.lower())
    return any(t in forms for t in toks)


def pick_sense(wn, sel, sp, issues):
    """sel is an index into the card's WordNet senses, or "pos:text" / "text" matching exactly
    one WordNet definition (case-insensitive substring)."""
    if isinstance(sel, int):
        if sel < len(wn):
            return wn[sel]
        issues.append(f'{sp}: sense index {sel} out of range')
        return None
    pos, _, text = sel.rpartition(':')
    hits = [s for s in wn if text.lower() in s['english_definition'].lower() and (not pos or s['pos'] == pos)]
    if len(hits) != 1:
        issues.append(f'{sp}: sense selector "{sel}" matched {len(hits)} senses')
        return None
    return hits[0]


def build_word(a, card, issues):
    sp = card['word']['spelling']
    wn = [s for s in card['senses'] if s['sense_id'].startswith('wn::')]
    examples = card['usage']['examples']
    ex_texts = [e['text'] or '' for e in examples]
    stage7_pairs = {f"{c['head']} {c['dependent']}".lower() for c in card['usage']['collocations']}
    forms = forms_of(card)
    senses = []
    for s in a['s']:
        real = pick_sense(wn, s['i'], sp, issues)
        if real is None:
            continue
        ctx = []
        for idx, note in s.get('ex', []):
            if idx >= len(examples):
                issues.append(f'{sp}: example index {idx} out of range'); continue
            ctx.append(dict(text=ex_texts[idx], note=note, source='corpus'))
        for text, note in s.get('edx', []):
            ctx.append(dict(text=text, note=note, source='editorial'))
        for e in ctx:
            if not has_form(e['text'], forms):
                issues.append(f'{sp}: example does not contain the word: {e["text"][:60]}')
        cols = []
        for p in s['col']:
            corpus = p.lower() in stage7_pairs or any(p.lower() in t.lower() for t in ex_texts)
            cols.append(dict(phrase=p, source='corpus' if corpus else 'editorial'))
        discs = []
        for d in s.get('d', []):
            basis = BASIS[d['b']]
            safe = d['b'] in ('gram', 'sem')
            disc = dict(otherSpelling=d['o'], otherHeadwordId=None, sharedMeaning=d['sh'], distinction=d['di'],
                        exampleContrast=dict(target=d['ec'][0], other=d['ec'][1]),
                        answerSafety=dict(basis=basis, isSingleAnswerSafe=safe, rationale=d['r']))
            if safe:
                sent, correct = d['bf']
                disc['blankFillTest'] = dict(sentence=sent, correctSpelling=correct)
                if '____' not in sent:
                    issues.append(f'{sp}/{d["o"]}: blank missing')
                options = {sp.lower(), d['o'].lower(), *[x.lower() for x in d['ad']]}
                if has_form(sent.replace('____', ' '), options | {o + 's' for o in options}):
                    issues.append(f'{sp}/{d["o"]}: an option word appears in the blank sentence')
            else:
                key = 'registerChoice' if d['b'] == 'reg' else 'impressionChoice'
                desc = 'scenarioDescription' if d['b'] == 'reg' else 'impressionDescription'
                disc[key] = {desc: d['sc'][0], 'correctSpelling': d['sc'][1], 'whyCorrect': d['sc'][2]}
            disc['additionalDistractors'] = d['ad']
            discs.append(disc)
        # Keep a collocation discrimination only when its correct phrase occurs in a real card
        # example: the preposition_blank / error_fix / collocation generators blank that sentence.
        # The differing word must also occur only once in that sentence, or its blank is ambiguous.
        def grounded(ph, wrong):
            pat = re.compile(r'\b' + r'\s+'.join(map(re.escape, ph.split())) + r'\b', re.I)
            diff = [x for x in ph.lower().split() if x not in wrong.lower().split()]
            for t in ex_texts:
                if not pat.search(t):
                    continue
                toks = re.findall(r"[a-z']+", t.lower())
                if all(toks.count(x) == 1 for x in diff):
                    return True
            return False
        cds = [dict(correctPhrase=c, wrongPhrase=w, whyWrong=y) for c, w, y in s.get('cd', []) if grounded(c, w)]
        for c in cds:
            if c['correctPhrase'] not in s['col']:
                issues.append(f'{sp}: collocationDiscrimination phrase not in col: {c["correctPhrase"]}')
        n_corpus = sum(1 for e in ctx if e['source'] == 'corpus')
        gn = s.get('gn') or (
            f"sourceDefinition copied verbatim from the Core220 bundle (Open English Wordnet). "
            f"{n_corpus} of {len(ctx)} context examples are real corpus sentences from this word's Stage7 "
            f"selection, chosen because they use this sense; gloss, nuance and contrasts follow the WordNet "
            f"definition and those examples.")
        sense = dict(senseId=real['sense_id'], pos=real['pos'], sourceDefinition=real['english_definition'],
                     coreGlossShort=s['g'], register=s['r'], connotation=s['c'], tone=s['t'], nuance=s['n'],
                     naturalCollocations=cols, contextExamples=ctx, synonymDiscriminations=discs)
        if cds:
            sense['collocationDiscriminations'] = cds
        sense['groundingNotes'] = gn
        senses.append(sense)
    return dict(headwordId=card['word']['headword_id'], spelling=sp,
                totalSensesInSource=len(card['senses']), coreSenses=senses,
                excludedSenseRationale=a['x'], enrichedAtUtc='2026-12-23T00:00:00.000Z',
                confidence='editorial_authored')


def main():
    bundle = json.loads(BUNDLE.read_text())
    by_spelling = {w['spelling']: w['headwordId'] for w in json.loads(WORDLIST.read_text())['words']}
    issues, done = [], set()
    for f in sorted(AUTHORED.glob('*.json')):
        words = []
        for a in json.loads(f.read_text()):
            hid = by_spelling.get(a['w'])
            if not hid:
                issues.append(f'{a["w"]}: not a Core220 extension word'); continue
            if a['w'] in done:
                issues.append(f'{a["w"]}: authored twice'); continue
            done.add(a['w'])
            words.append(build_word(a, bundle['cards'][hid], issues))
        out = OUT_DIR / f'core220_{f.stem}.json'
        out.write_text(json.dumps(dict(schemaVersion='stage14-enrichment-v1',
                                       batchLabel=f'core220_extension_{f.stem}', words=words),
                                  ensure_ascii=False, indent=1))
    missing = sorted(set(by_spelling) - done)
    print(json.dumps(dict(authored=len(done), missing=len(missing), issues=issues), ensure_ascii=False, indent=1))
    return 1 if issues else 0


if __name__ == '__main__':
    sys.exit(main())
