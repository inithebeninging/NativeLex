"""Expansion batches (500-word first expansion): runs the SAME Stage7 example/collocation pipeline
and Stage9 card assembly as Core220, for one batch of words, by reusing core220_stage7.py and
core220_cards.py with their paths and phase pointed at the expansion files. Core220's own files
(stage10_core220.sqlite, core220_bundle.json) are never written.

    ../../stage7/venv/bin/python expansion_batch.py plan                 # writes batches/plan.json + bNN/wordlist.json
    ../../stage7/venv/bin/python expansion_batch.py stage7 --batch b01   # examples/collocations into stage10_expansion.sqlite
    ../../stage7/venv/bin/python expansion_batch.py cards  --batch b01   # batches/b01/cards.json

Batches live in stage14/data/expansion/batches/<batch>/.
"""
import hashlib
import json
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
EXP = ROOT / 'stage14' / 'data' / 'expansion'
BATCHES = EXP / 'batches'
OUT_DB = HERE.parent / 'output' / 'stage10_expansion.sqlite'
PHASE = 'expansion_500'
BATCH_SIZE = 20
# Per batch, close to the 500's level mix (250/170/80): 10 B2, 7 C1, 3 C2.
BATCH_MIX = {'B2': 10, 'C1': 7, 'C2': 3}


# Words permanently removed from the expansion (user decision 2026-12-26).
BLOCKED_IDS = {'3e124d62045c0e647a88da08787c8dc8c68337d58b364ab1c08727d9d21b3735'}  # rape
BLOCKED_RE = re.compile(r"\brap(e|es|ed|ing|ist|ists)\b", re.I)


FOUND_ESTABLISH_RE = re.compile(r"\b(found(ed|ing|s)|to found)\b", re.I)
SUPPLEMENT = ROOT / 'stage14' / 'data' / 'expansion' / 'supplement_examples.json'
_supp = None


def append_supplement(card):
    """Append the user-supplied example (NativeLex_examples/collocations) after the pipeline examples,
    so authored example indices stay stable."""
    global _supp
    if _supp is None:
        _supp = json.loads(SUPPLEMENT.read_text())['words'] if SUPPLEMENT.exists() else {}
    entry = _supp.get(card['word']['spelling'])
    ex = card['usage']['examples']
    if not entry:
        return
    texts = ([entry['text']] if entry.get('text') else []) + list(entry.get('extra', []))
    for text in texts:
        if any(e.get('text') == text for e in ex):
            continue
        ex.append(dict(rank=len(ex) + 1, source_shard='nativelex', sentence_id='nlx-' + hashlib.sha1(text.encode()).hexdigest()[:24],
                       text=text, distribution_status='allowed', selection_method='nativelex_supplement',
                       sense_id=None, sense_status='review_required', phrases=entry.get('phrases', []) if text == entry.get('text') else []))


def batch_dir(name):
    d = BATCHES / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def plan():
    """Splits the 500 into 25 batches. Words with no data gap go first, so early batches need no
    external data; each batch keeps the level mix while words of that level remain."""
    sel = json.loads((EXP / 'expansion500_selection.json').read_text())['words']
    con = sqlite3.connect(f"file:{ROOT / 'stage5' / 'output' / 'nativelex_dictionary.sqlite'}?mode=ro", uri=True)
    hid = {}
    for i, s, k in con.execute('SELECT id, spelling, casefold_key FROM stage4_headwords'):
        if s == k:  # the lower-case headword, not a capitalized homograph
            hid.setdefault(s, i)
    queues = {lv: sorted((w for w in sel if w['level'] == lv), key=lambda w: (len(w['gaps']) > 0, w['ngslRank'] or 10**6)) for lv in BATCH_MIX}
    batches = []
    while any(queues.values()):
        b = []
        for lv, n in BATCH_MIX.items():
            b += [queues[lv].pop(0) for _ in range(min(n, len(queues[lv])))]
        for lv in BATCH_MIX:  # top up when a level has run out
            while len(b) < BATCH_SIZE and queues[lv]:
                b.append(queues[lv].pop(0))
        batches.append(b)
    out = []
    for n, b in enumerate(batches, 1):
        name = f'b{n:02d}'
        words = [dict(spelling=w['spelling'], headwordId=hid.get(w['spelling']), level=w['level'], gaps=w['gaps']) for w in b]
        missing = [w['spelling'] for w in words if not w['headwordId']]
        if missing:
            raise SystemExit(f'{name}: no Stage4 headword for {missing}')
        (batch_dir(name) / 'wordlist.json').write_text(json.dumps(dict(schemaVersion='expansion-wordlist-v1', batch=name, words=words), indent=1))
        out.append(dict(batch=name, words=[w['spelling'] for w in words], levels=dict(Counter(w['level'] for w in words)), withGaps=sum(1 for w in words if w['gaps'])))
    (BATCHES / 'plan.json').write_text(json.dumps(dict(batches=out), indent=1))
    print(json.dumps(out[:3], indent=1), f'... {len(out)} batches')


def run_stage7(name):
    sys.path.insert(0, str(HERE))
    import core220_stage7 as s7
    s7.PHASE = PHASE
    s7.WORDLIST = batch_dir(name) / 'wordlist.json'
    s7.OUT_DB = OUT_DB
    report = s7.run()
    # Same public-rights-first re-selection core220_stage7's __main__ applies (beta_gap_fill's
    # public_profile with the phase swapped), then the top-up to 20.
    gap_path = HERE / 'beta_gap_fill.py'
    src = gap_path.read_text()
    assert "c.phase='beta_600_gap_fill'" in src
    ns = {'__file__': str(gap_path), '__name__': 'beta_gap_fill'}
    exec(compile(src.split('if __name__ ==')[0].replace("c.phase='beta_600_gap_fill'", f"c.phase='{PHASE}'")
                 .replace("'rerun_mmr_public_gap_fill'", "'rerun_mmr_public_expansion'"), 'public_profile', 'exec'), ns)
    report['public_profile'] = ns['public_profile'](OUT_DB)
    topped = s7.topup_public(OUT_DB)
    print(json.dumps(dict(report=report, topup=topped), default=str)[:2000])


def run_cards(name):
    sys.path.insert(0, str(HERE))
    import core220_cards as cc
    cc.CORE_DB = OUT_DB
    cc.PHASE = PHASE
    words = json.loads((batch_dir(name) / 'wordlist.json').read_text())['words']
    hids = [w['headwordId'] for w in words]
    con = cc.s9connect.connect()
    con.execute(f"ATTACH DATABASE '{OUT_DB}' AS c220")
    con.execute(f"ATTACH DATABASE 'file:{ROOT / 'stage9' / 'output' / 'stage9.sqlite'}?mode=ro' AS s9")
    con.execute('CREATE TABLE IF NOT EXISTS c220.sense_status (headword_id TEXT, sense_id TEXT, status TEXT, basis TEXT, PRIMARY KEY (headword_id, sense_id))')
    ph = ','.join('?' * len(hids))
    con.execute(f'DELETE FROM c220.sense_status WHERE headword_id IN ({ph})', hids)
    con.executemany('INSERT INTO c220.sense_status VALUES (?,?,?,?)', cc.sense_status_rows(con, hids))
    saved = sys.modules.pop('connect')
    sys.path.insert(0, str(ROOT / 'stage8' / 'scripts'))
    cc.s8rel = cc._load('s8_semantic_relations', ROOT / 'stage8' / 'scripts' / 'semantic_relations.py')
    sys.modules['connect'] = saved
    rel = [(r[0], r[1], r[6]) for r in cc.s8rel.wordnet_direct_relations(con, hids)]
    cards = {}
    out = cc._OutCon(con)
    for w in words:
        h = w['headwordId']
        word = cc.s9cards.word_level(con, h, w['spelling'])
        senses = cc.s9cards.sense_level(con, out, h)
        usage = cc.usage_level(con, h)
        contrast = cc.contrast_level(con, h, rel)
        comp = cc.s9cards.completeness(word, senses, usage, contrast)
        cards[h] = dict(schema_version=cc.s9cards.SCHEMA_VERSION, word=word, senses=senses, usage=usage, contrast=contrast, completeness=comp)
    con.commit()
    tagged = cc.annotate_example_senses(con, cards, 'c220', PHASE)
    # Permanently removed words: drop their example sentences from every card.
    for card in cards.values():
        ex = card.get('usage', {}).get('examples') or []
        card['usage']['examples'] = [e for e in ex if not BLOCKED_RE.search(e.get('text', ''))]
        if card['word']['spelling'] == 'found':
            # 'found' = establish: drop past-tense 'find' sentences (keep founded / founding / to found).
            card['usage']['examples'] = [e for e in card['usage']['examples'] if FOUND_ESTABLISH_RE.search(e.get('text', ''))]
        append_supplement(card)
    # Stage8 rows: the original stage8.sqlite plus the expansion run (stage8/scripts/expansion_run.py),
    # de-duplicated per (candidate, kind).
    distractors, seen = {}, set()
    for db in ('stage8.sqlite', 'stage8_expansion.sqlite'):
        db_path = ROOT / 'stage8' / 'output' / db
        if not db_path.exists():
            continue
        s8 = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        for t, c, kind, status, pm in s8.execute(
                f"SELECT target_headword_id, candidate_headword_id, source_kind, status, pos_match FROM distractors WHERE target_headword_id IN ({ph})", hids):
            if (t, c, kind) in seen or c in BLOCKED_IDS:
                continue
            seen.add((t, c, kind))
            distractors.setdefault(t, []).append(dict(candidate=c, kind=kind, status=status, pos_match=pm))
        s8.close()
    path = batch_dir(name) / 'cards.json'
    path.write_text(json.dumps(dict(phase=PHASE, batch=name, cards=cards, distractors=distractors), ensure_ascii=False, default=str))
    print(json.dumps(dict(cards=len(cards), sense_tagged=tagged,
                          examples={c['word']['spelling']: len(c['usage']['examples']) for c in cards.values()},
                          collocations={c['word']['spelling']: len(c['usage']['collocations']) for c in cards.values()},
                          wn_senses={c['word']['spelling']: sum(1 for s in c['senses'] if s['sense_id'].startswith('wn::')) for c in cards.values()},
                          with_stage8_distractors=len(distractors)), ensure_ascii=False))


if __name__ == '__main__':
    cmd = sys.argv[1]
    name = sys.argv[sys.argv.index('--batch') + 1] if '--batch' in sys.argv else None
    {'plan': lambda: plan(), 'stage7': lambda: run_stage7(name), 'cards': lambda: run_cards(name)}[cmd]()
