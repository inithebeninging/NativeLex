"""Stage 14: read-only survey for the next word-pool expansion (no AI, no writes besides the report).

Universe: COCA top-5000 lemmas + NGSL 1.2 + AWL + NAWL (data_engine/output/full_vocabulary_pool.jsonl,
NativeLex_Lists/words_unique.csv), minus Core220, function words and Stage5b exclusions.

Per candidate it measures what the current pipeline needs:
  level      cefrpy (clamped like tag_levels.py) and the corpus frequency band
  senses     OEWN senses (wn_lexical_entries/wn_senses)
  examples   sentences in the unified Stage6 + Stage6b corpus (Stage7's corpus) containing the word or
             a regular inflection -- a card wants 20; Core220 is measured the same way as a baseline
  colloc.    candidate collocation partners: frequent content-word neighbours in those sentences
             (a cheap proxy for Stage7's logdice collocations)
  distract.  semantic neighbours inside the candidate pool + Core220 (shared synset, similar_to,
             also, hypernym/sister) -- MCQ wrong options must be real words of the pool
Writes stage14/output/expansion_pool_survey.json.

    ../../stage7/venv/bin/python survey_expansion_pool.py
"""
import collections
import csv
import json
import re
import sqlite3
from pathlib import Path

from cefrpy import CEFRAnalyzer

ROOT = Path(__file__).resolve().parents[2]
POOL = ROOT / 'data_engine/output/full_vocabulary_pool.jsonl'
INFLECTIONS = ROOT / 'data_engine/output/inflection_candidates.jsonl'
WORDS_UNIQUE = ROOT / 'NativeLex_Lists/words_unique.csv'
BUNDLE = ROOT / 'stage10/data/core220_bundle.json'
CORPUS = ROOT / 'stage6b/output/corpus_expansion.sqlite'
CORPUS6 = ROOT / 'stage6/output/corpus.sqlite'
DICT = ROOT / 'stage5/output/nativelex_dictionary.sqlite'
STAGE5B = ROOT / 'stage5b/output/nativelex_stage5b.sqlite'
OUT = ROOT / 'stage14/output/expansion_pool_survey.json'
EXPORT_DIR = ROOT / 'stage14/data/expansion'
POS_NAME = {'n': 'noun', 'v': 'verb', 'a': 'adjective', 's': 'adjective', 'r': 'adverb'}
LEVEL_ORDER = {'C2': 0, 'C1': 1, 'B2': 2}
# Confirmed first expansion (2026-12-26): 500 words, by level.
FIRST_EXPANSION_QUOTA = {'B2': 250, 'C1': 170, 'C2': 80}

FREQ_B2, FREQ_C1 = 30.0, 5.0  # same bands as tag_levels.py
NEED_EXAMPLES = 20
MIN_EXAMPLES = 8
MIN_COLLOC_PARTNERS = 3
MIN_DISTRACTORS = 3
STOP = set("""a an the and or but if of to in on at by for with from as is are was were be been being am do does did
have has had i you he she it we they me him her us them my your his its our their this that these those there here
not no so than then too very can could will would shall should may might must just also only about into over after
before up down out off again what which who whom whose when where why how all any both each few more most other some
such own same s t don now one two""".split())
NEIGHBOUR_RELS = {'similar', 'also', 'hypernym', 'hyponym'}
# Not taught as headwords: vulgar words, interjections, abbreviations.
NOT_TAUGHT = set('fuck fucking fucked shit piss bitch damn ass crap aah ooh uh huh hmm yeah okay ceo dna neo tv gay sexy goodbye tech auto rape'.split())


def universe():
    words = {}
    with POOL.open() as f:
        for line in f:
            o = json.loads(line)
            ds = set(o['datasets'])
            src = [n for n, key in (('COCA5000', 'COCA-top5000-lemmas'), ('NGSL', 'NGSL-1.2-stats')) if key in ds]
            if src:
                words.setdefault(o['spelling'].lower(), {'id': o['id'], 'sources': set()})['sources'].update(src)
    with WORDS_UNIQUE.open(encoding='utf-8-sig') as f:
        for r in csv.DictReader(f):
            w = words.setdefault(r['headword'].lower(), {'id': None, 'sources': set()})
            if r['awl_sublist']:
                w['sources'].add('AWL')
            if r['in_nawl'] == '1':
                w['sources'].add('NAWL')
    return words


def main():
    core = {c['word']['spelling'].lower() for c in json.load(BUNDLE.open())['cards'].values()}
    words = universe()
    excluded = set()
    con5b = sqlite3.connect(f'file:{STAGE5B}?mode=ro', uri=True)
    ids = {w['id']: s for s, w in words.items() if w['id']}
    for hid, decision in con5b.execute('SELECT headword_id, decision FROM precise_filter_decision'):
        if hid in ids and decision in ('exclude_candidate', 'separate_pool'):
            excluded.add(ids[hid])
    # An inflected form of another lemma (found -> find, planning -> plan) is taught with that
    # lemma, not as a headword of its own -- unless AWL/NAWL list it as a headword.
    inflected = set()
    with INFLECTIONS.open() as f:
        for line in f:
            o = json.loads(line)
            if any(l['lemma'].lower() != o['spelling'].lower() for l in o['linked_lemmas']):
                inflected.add(o['spelling'].lower())
    def is_form(s, w):
        if w['sources'] & {'AWL', 'NAWL'}:
            return False
        if s in inflected:
            return True
        for suf, back in (('ing', ''), ('ing', 'e'), ('ed', ''), ('ed', 'e'), ('ied', 'y'), ('s', ''), ('es', '')):
            if s.endswith(suf) and (s[: -len(suf)] + back) in words and len(s) - len(suf) >= 3:
                return True
        return False
    cand = {s: w for s, w in words.items()
            if s not in core and s not in STOP and s not in excluded and s not in NOT_TAUGHT
            and re.fullmatch(r'[a-z]{3,}', s) and not is_form(s, w)}
    measured = set(cand) | core
    form_of = {}
    for w in measured:
        for f in (w, w + 's', w + 'es', w + 'ed', w + 'd', w + 'ing', w[:-1] + 'ing' if w.endswith('e') else w, w[:-1] + 'ies' if w.endswith('y') else w, w[:-1] + 'ied' if w.endswith('y') else w):
            # A form that is itself a separate word of the list (pants, glasses) is not counted
            # for the shorter word (pant, glass).
            if f != w and f in words:
                continue
            form_of.setdefault(f, w)

    # WordNet senses and semantic neighbours
    con = sqlite3.connect(f'file:{DICT}?mode=ro', uri=True)
    synsets_of = collections.defaultdict(set)
    lemmas_of = collections.defaultdict(set)
    pos_senses = collections.defaultdict(collections.Counter)
    for lemma, syn, pos in con.execute('SELECT e.lemma_casefold, s.synset_id, e.pos_raw FROM wn_senses s JOIN wn_lexical_entries e ON e.id = s.lexical_entry_id'):
        synsets_of[lemma].add(syn)
        pos_senses[lemma][POS_NAME.get(pos, pos)] += 1
        lemmas_of[syn].add(lemma)
    rel = collections.defaultdict(set)
    for a, t, b in con.execute('SELECT synset_id, rel_type, target_synset_id FROM wn_synset_relations'):
        if t in NEIGHBOUR_RELS:
            rel[a].add(b)
    pool_words = set(cand) | core

    def neighbours(word):
        out = set()
        for syn in synsets_of.get(word, ()):
            near = {syn} | rel[syn]
            for h in [x for x in rel[syn]]:  # sisters through a shared hypernym
                near |= rel[h]
            for n in near:
                out |= lemmas_of[n]
        return (out & pool_words) - {word}

    # corpus: sentence counts, token frequency, neighbour words
    sent_count = collections.Counter()
    tok_count = collections.Counter()
    partners = collections.defaultdict(collections.Counter)
    capitalized = collections.Counter()  # mid-sentence capitalized occurrences (proper-noun signal)
    midsentence = collections.Counter()
    total = 0

    def sentences():
        c6b = sqlite3.connect(f'file:{CORPUS}?mode=ro', uri=True)
        for text, mode in c6b.execute('SELECT normalized_text, acquisition_mode FROM sentences'):
            yield text, mode in ('general_sample', 'literary_full_pass')
        c6 = sqlite3.connect(f'file:{CORPUS6}?mode=ro', uri=True)
        for (text,) in c6.execute('SELECT normalized_text FROM sentences'):
            yield text, False

    for text, counts_for_frequency in sentences():
        if not text:
            continue
        for m in re.finditer(r'(?<=[a-z,;] )([A-Za-z]+)', text):
            w = form_of.get(m.group(1).lower())
            if w:
                midsentence[w] += 1
                if m.group(1)[0].isupper():
                    capitalized[w] += 1
        toks = re.findall(r'[a-z]+', text.lower())
        if counts_for_frequency:
            total += len(toks)
        seen = set()
        for i, t in enumerate(toks):
            w = form_of.get(t)
            if not w:
                continue
            if counts_for_frequency and t == w:
                tok_count[w] += 1
            if w not in seen:
                seen.add(w)
                sent_count[w] += 1
                for n in toks[max(0, i - 2):i] + toks[i + 1:i + 3]:
                    if n not in STOP and len(n) > 2:
                        partners[w][n] += 1

    # General-English frequency (NGSL 31k rank, SUBTLEX-US spoken per million), for the
    # selection level -- the literary corpus alone rates easy-but-rare words (goodbye) as C2.
    ngsl_rank, subtlex = {}, {}
    for spelling, dataset, rank, fpm in con.execute(
            "SELECT h.casefold_key, f.dataset, f.rank, f.freq_per_million FROM stage4_frequency_summary f "
            "JOIN stage4_headwords h ON h.id = f.headword_id WHERE f.dataset IN ('NGSL-31k-research','SUBTLEX-US')"):
        if dataset == 'NGSL-31k-research' and rank:
            ngsl_rank[spelling] = min(rank, ngsl_rank.get(spelling, 10**9))
        elif dataset == 'SUBTLEX-US' and fpm:
            subtlex[spelling] = max(fpm, subtlex.get(spelling, 0))
    cefr = CEFRAnalyzer()
    rows = []
    for s in cand:
        per_m = tok_count[s] / total * 1e6
        band = 'B2' if per_m >= FREQ_B2 else 'C1' if per_m >= FREQ_C1 else 'C2'
        lv = cefr.get_average_word_level_CEFR(s)
        lv = str(lv) if lv else None
        n_senses = len(synsets_of.get(s, ()))
        rows.append({
            'spelling': s, 'sources': sorted(cand[s]['sources']), 'cefrpy': lv, 'freqPerMillion': round(per_m, 2), 'band': band,
            'pos': [p for p, _ in pos_senses[s].most_common()], 'senses': n_senses, 'sentences': sent_count[s],
            'ngslRank': ngsl_rank.get(s), 'subtlexPerMillion': subtlex.get(s, 0.0),
            'capitalizedShare': round(capitalized[s] / midsentence[s], 2) if midsentence[s] >= 5 else None,
            'collocPartners': sum(1 for _, k in partners[s].items() if k >= 3),
            'distractors': len(neighbours(s)),
        })

    def target(r):
        """B2-C2 by cefrpy (or by frequency when cefrpy does not know it); a B1 word with >= 4
        senses as a polysemy candidate (its advanced senses). A1/A2 words are left out."""
        if r['senses'] == 0:
            return None
        if r['cefrpy'] in ('B2', 'C1', 'C2') or (r['cefrpy'] is None and r['band'] in ('C1', 'C2')):
            return 'advanced'
        if r['cefrpy'] == 'B1' and r['senses'] >= 4:
            return 'polysemous_b1'
        return None

    for r in rows:
        r['kind'] = target(r)
    targets = [r for r in rows if r['kind']]
    ready = lambda r: r['sentences'] >= NEED_EXAMPLES and r['collocPartners'] >= MIN_COLLOC_PARTNERS and r['distractors'] >= MIN_DISTRACTORS
    lv_of = lambda r: r['cefrpy'] if r['cefrpy'] in ('B2', 'C1', 'C2') else r['band']

    def summarize(group):
        return {
            'words': len(group),
            'byLevel': dict(collections.Counter(lv_of(r) for r in group)),
            'examples>=20': sum(r['sentences'] >= NEED_EXAMPLES for r in group),
            'examples8-19': sum(MIN_EXAMPLES <= r['sentences'] < NEED_EXAMPLES for r in group),
            'examples<8': sum(r['sentences'] < MIN_EXAMPLES for r in group),
            'collocPartners>=3': sum(r['collocPartners'] >= MIN_COLLOC_PARTNERS for r in group),
            'distractors>=3': sum(r['distractors'] >= MIN_DISTRACTORS for r in group),
            'allThreeReady': sum(ready(r) for r in group),
            'readyByLevel': dict(collections.Counter(lv_of(r) for r in group if ready(r))),
            'senses_total': sum(r['senses'] for r in group),
            'polysemous(>=3 senses)': sum(r['senses'] >= 3 for r in group),
        }

    # Advanced words first, then B1 polysemy candidates; ready ones first; then by frequency.
    ranked = sorted(targets, key=lambda r: (r['kind'] != 'advanced', not ready(r), -r['freqPerMillion']))
    core_rows = [{'sentences': sent_count[w], 'collocPartners': sum(1 for _, k in partners[w].items() if k >= 3), 'distractors': len(neighbours(w)), 'senses': len(synsets_of.get(w, ())), 'cefrpy': None, 'band': 'B2'} for w in core]
    report = {
        'universe': len(words), 'afterCoreAndFilters': len(cand), 'targets': summarize(targets),
        'bySource': {src: summarize([r for r in targets if src in r['sources']]) for src in ('COCA5000', 'NGSL', 'AWL', 'NAWL')},
        'core220Baseline': summarize(core_rows),
        'byKind': {k: summarize([r for r in targets if r['kind'] == k]) for k in ('advanced', 'polysemous_b1')},
        'firstWave500': summarize(ranked[:500]),
        'firstWave1000': summarize(ranked[:1000]),
        'samples': {
            'ready': [r['spelling'] for r in ranked if ready(r)][:15],
            'rank480-500': [r['spelling'] for r in ranked[480:500]],
            'fewExamples': [r['spelling'] for r in targets if r['sentences'] < MIN_EXAMPLES][:15],
            'fewDistractors': [r['spelling'] for r in targets if r['distractors'] < MIN_DISTRACTORS and r['sentences'] >= NEED_EXAMPLES][:15],
        },
        'corpusTokens': total,
    }
    OUT.write_text(json.dumps(report, indent=2))

    # The confirmed 500 (B2 250 / C1 170 / C2 80): ready words only.
    #  - selection level: NGSL rank band (<=2500 basic, <=5000 B2, <=9000 C1, else C2), capped at B2
    #    when common in speech (SUBTLEX >= 10/M), then combined with cefrpy as tag_levels does
    #    (two steps apart -> C1). Final per-sense levels still come from tag_levels.py.
    #  - left out: basic words (NGSL <= 2500 and cefrpy <= B1, or selection level basic),
    #    proper-noun-like words (capitalized mid-sentence >= 40%), B1 polysemy candidates (their
    #    advanced senses need sense-by-sense choice -- a later wave).
    idx = {'B2': 0, 'C1': 1, 'C2': 2}
    def selection_level(r):
        rank = r['ngslRank']
        if rank is None:
            band = r['band']
        elif rank <= 2500:
            return None
        else:
            band = 'B2' if rank <= 5000 else 'C1' if rank <= 9000 else 'C2'
        if r['subtlexPerMillion'] >= 10:
            band = 'B2'
        c = r['cefrpy']
        if c in ('A1', 'A2'):
            return None
        c = 'B2' if c in ('B1', 'B2') else c
        if c in idx and abs(idx[c] - idx[band]) == 2:
            return 'C1'
        return band if c not in idx else (band if idx[band] >= idx[c] else c) if r['subtlexPerMillion'] < 10 else band
    selectable = []
    for r in targets:
        if r['kind'] != 'advanced':
            continue
        if (r['capitalizedShare'] or 0) >= 0.4:
            continue
        lv = selection_level(r)
        if lv:
            selectable.append(dict(r, level=lv))
    chosen = []
    for level, quota in FIRST_EXPANSION_QUOTA.items():
        # Ready words first (no external data needed), then the most frequent of the rest.
        pool = sorted((r for r in selectable if r['level'] == level), key=lambda r: (not ready(r), r['ngslRank'] or 10**6, r['spelling']))
        chosen += pool[:quota]
    for r in chosen:
        r['gaps'] = [g for g, bad in (('examples', r['sentences'] < NEED_EXAMPLES), ('collocations', r['collocPartners'] < MIN_COLLOC_PARTNERS), ('distractors', r['distractors'] < MIN_DISTRACTORS)) if bad]
    print('selectable by level', dict(collections.Counter(r['level'] for r in selectable)),
          'ready in 500 by level', dict(collections.Counter(r['level'] for r in chosen if not r['gaps'])),
          'gaps in 500', dict(collections.Counter(g for r in chosen for g in r['gaps'])), file=__import__('sys').stderr)

    # Gap exports for external enrichment, hardest level first (C2 -> C1 -> B2), then by
    # general frequency. Level = the selection level (basic words clamp to B2, as tag_levels does);
    # inSelection marks the confirmed 500.
    chosen_set = {r['spelling'] for r in chosen}
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    order = lambda r: (LEVEL_ORDER[(selection_level(r) or 'B2')], r.get('ngslRank') or 10**6, r['spelling'])
    def export(name, keep, fields):
        items = [dict({'word': r['spelling'], 'level': (selection_level(r) or 'B2'), 'pos': r['pos'], 'inSelection': r['spelling'] in chosen_set}, **{k: r[v] for k, v in fields.items()}) for r in sorted(filter(keep, targets), key=order)]
        (EXPORT_DIR / name).write_text(json.dumps({'criteria': name, 'count': len(items), 'items': items}, indent=2, ensure_ascii=False))
        return len(items)
    n1 = export('missing_collocations.json', lambda r: r['collocPartners'] < MIN_COLLOC_PARTNERS, {'currentCollocations': 'collocPartners'})
    n2 = export('missing_examples.json', lambda r: r['sentences'] < NEED_EXAMPLES, {'currentExamples': 'sentences'})
    n3 = export('missing_distractors.json', lambda r: r['distractors'] < MIN_DISTRACTORS, {})

    (EXPORT_DIR / 'expansion500_selection.json').write_text(json.dumps({'quota': FIRST_EXPANSION_QUOTA, 'count': len(chosen), 'words': chosen}, indent=2))
    print('exports', n1, n2, n3, 'selection', len(chosen), file=__import__('sys').stderr)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
