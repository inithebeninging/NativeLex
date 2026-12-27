#!/usr/bin/env python3
"""Stage 14: build editorial article JSONs for Core220 chapters 3-9 from compact specs.

Reads data/automation/core220_articles/articles.json, finds every form of that chapter's
words in the text (headword + bundle inflections, whole-word, case-insensitive), and writes
data/articles/chapter{N}_core220_{slug}.json in the existing Article schema.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPECS = ROOT / 'stage14/data/automation/core220_articles/articles.json'
CORPUS_SPECS = ROOT / 'stage14/data/automation/core220_articles/corpus_excerpts.json'
BUNDLE = ROOT / 'stage10/data/core220_bundle.json'
OUT = ROOT / 'stage14/data/articles'
CHAPTER_SIZE = 22


def main():
    cards = json.loads(BUNDLE.read_text())['cards']
    ids = list(cards)
    report = {}
    specs = [dict(a, kind='editorial') for a in json.loads(SPECS.read_text())]
    specs += [dict(a, kind='corpus') for a in json.loads(CORPUS_SPECS.read_text())]
    for a in specs:
        # Editorial pieces highlight this chapter's words; real excerpts (which hold only a few of
        # them) also highlight words from earlier chapters, already learned.
        lo = 0 if a['kind'] == 'corpus' else a['chapter'] * CHAPTER_SIZE
        chapter_ids = ids[lo:(a['chapter'] + 1) * CHAPTER_SIZE]
        text = a['text']
        mentions, covered = [], set()
        for hid in chapter_ids:
            w = cards[hid]['word']
            forms = sorted({w['spelling'], *[i['spelling'] for i in w['inflections_and_derivatives']]}, key=len, reverse=True)
            pat = re.compile(r'\b(' + '|'.join(map(re.escape, forms)) + r')\b', re.I)
            for m in pat.finditer(text):
                mentions.append(dict(headwordId=hid, spelling=m.group(0), charStart=m.start(), charEnd=m.end()))
                covered.add(w['spelling'])
        mentions.sort(key=lambda m: m['charStart'])
        qs = [dict(id=q['id'], prompt=q['p'], explanation=q['e'],
                   options=[dict(id='abcd'[i], label=lab, isCorrect=why is None, whyWrong=why)
                            for i, (lab, why) in enumerate(q['o'])]) for q in a['q']]
        art = dict(articleId=f"article.chapter{a['chapter']}.{a['slug']}", title=a['title'],
                   unlockChapterIndex=a['chapter'], text=text, mentions=mentions,
                   comprehensionQuestions=qs, authoredAtUtc='2026-12-23T00:00:00.000Z',
                   source='editorial_authored', lengthCategory='general')
        if a['kind'] == 'corpus':
            art.update(source='corpus_excerpt', attribution=a['attribution'], lengthCategory=a['lengthCategory'])
        (OUT / f"chapter{a['chapter']}_core220_{a['slug']}.json").write_text(json.dumps(art, ensure_ascii=False, indent=2))
        report[f"{a['chapter']}-{a['kind']}"] = dict(words=len(text.split()), covered=len(covered), mentions=len(mentions),
                                    missing=[cards[h]['word']['spelling'] for h in chapter_ids if cards[h]['word']['spelling'] not in covered])
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
