#!/usr/bin/env python3
"""Stage 14: fix the lesson order by tier, one unit per sense.

Every enriched sense is one curriculum unit, ordered by tier (B2_1, B2_2, ... C2_3) and, within a
tier, by sense frequency (high -> low; see tag_levels.py). The units are then cut into chapters of
CHAPTER_SIZE distinct words: a word whose senses sit in different tiers appears in each of those
chapters, taught only the sense(s) that belong there (the river "bank" comes later than the money
"bank"). Two senses of one word that fall in the same chapter are taught together there.

Output: stage14/data/curriculum/curriculum_order.json, read by stage13's prepare_assets.mjs (chapter
files) and the Stage14 simulation. Run after tag_levels.py.

    python3 build_curriculum_order.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENRICHMENT = ROOT / 'stage14/data/enrichment'
OUT = ROOT / 'stage14/data/curriculum/curriculum_order.json'
CHAPTER_SIZE = 22
TIERS = [f'{level}_{n}' for level in ('B2', 'C1', 'C2') for n in (1, 2, 3)]


def main():
    units = []
    for path in sorted(ENRICHMENT.glob('*.json')):
        for w in json.loads(path.read_text())['words']:
            for s in w['coreSenses']:
                units.append(dict(senseId=s['senseId'], headwordId=w['headwordId'], spelling=w['spelling'],
                                  level=s['level'], tier=s['tier'],
                                  frequencyPerMillion=s['levelEvidence']['senseFrequencyPerMillion']))
    units.sort(key=lambda u: (TIERS.index(u['tier']), -u['frequencyPerMillion'], u['senseId']))

    chapters = []
    current = None
    for u in units:
        if current is None or (u['headwordId'] not in current and len(current) >= CHAPTER_SIZE):
            current = {}
            chapters.append(current)
        current.setdefault(u['headwordId'], []).append(u['senseId'])
    chapter_list = [dict(chapterIndex=i, headwordIds=list(ch), senseIdsByHeadword=ch) for i, ch in enumerate(chapters)]

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(dict(schemaVersion='curriculum-order-v1', tiers=TIERS, chapterSize=CHAPTER_SIZE,
                                   units=[{k: u[k] for k in ('senseId', 'headwordId', 'spelling', 'tier', 'frequencyPerMillion')} for u in units],
                                   chapters=chapter_list), ensure_ascii=False, indent=1))
    repeated = sum(1 for h in {u['headwordId'] for u in units} if sum(h in ch for ch in chapters) > 1)
    print(json.dumps(dict(units=len(units), chapters=len(chapters), wordsInMoreThanOneChapter=repeated,
                          chapterTiers=[sorted({u['tier'] for u in units if u['headwordId'] in ch and u['senseId'] in ch[u['headwordId']]}) for ch in chapters])))


if __name__ == '__main__':
    main()
