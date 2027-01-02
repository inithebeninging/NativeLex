#!/usr/bin/env python3
"""Stage 14: tag every enriched sense with a CEFR level -- "B2" | "C1" | "C2" -- offline, no AI.

Signals (all local):
  1. cefrpy (pip package, its own bundled word/POS level data): the level of the word for the
     sense's part of speech, else the word's average level.
  2. Corpus frequency: occurrences per million tokens of the word's forms in the Stage6b corpus
     (general_sample + literary_full_pass sentences; targeted_acquisition is left out because it
     was collected FOR these words and would inflate them).
       >= 30 / M -> B2,  5-30 / M -> C1,  < 5 / M -> C2
  Combination: cefrpy's level, clamped to B2..C2 (A1-B2 all count as B2 here). If cefrpy and the
  frequency band are two steps apart (B2 vs C2) the level is the middle one, C1. A word cefrpy
  does not know takes the frequency band.
  3. Polysemy: each word has ONE basic sense, taken from ALL its WordNet senses (not only the
     taught ones): the sense Stage7's sense disambiguation assigned the most sentences to
     (confirmed + sense_candidates), counted in the modern general_sample sentences first (the
     literary books over-represent old senses -- e.g. the river "bank"; at least 3 sentences),
     else in all sentences (at least 5). WordNet splits meanings finely, so a taught sense with at
     least half the top sense's count is basic too. Without enough evidence, the first taught
     sense is the basic one. Every taught sense that is NOT the basic sense is one level above
     the higher of its own level and the basic sense's level, capped at C2 -- so a word taught
     only in an advanced meaning ("table" = postpone) is raised too.
     A level set by hand in data/level_review/sense_level_review.csv (column reviewLevel, matched
     by senseId) replaces the computed level for that sense (rule 'reviewed').

  4. Tier: within each level, senses are sorted by sense frequency (high -> low) and cut into
     thirds: <level>_1 (most frequent), _2, _3 -- B2_1 ... C2_3. Sense frequency = the word's
     per-million frequency x the sense's share of the word's Stage7 sense-disambiguated
     sentences (all its WordNet senses; +0.5 smoothing so a sense with no sentences still ranks).

Writes `level`, `tier` and `levelEvidence` onto every sense in stage14/data/enrichment/*.json. Run after
build_core220_enrichment.py and attach_confirmed_examples.py (the build rewrites core220_*.json).
Needs cefrpy, installed in stage7/venv:

    ../../stage7/venv/bin/python tag_levels.py
"""
import collections
import csv
import json
import re
import sqlite3
from pathlib import Path

from cefrpy import CEFRAnalyzer

ROOT = Path(__file__).resolve().parents[2]
ENRICHMENT = ROOT / 'stage14/data/enrichment'
BUNDLE = ROOT / 'stage10/data/nativelex_bundle.json'
CORPUS = ROOT / 'stage6b/output/corpus_expansion.sqlite'
MIN_SENSE_EVIDENCE = {'general': 3, 'all': 5}
BASIC_SHARE_OF_TOP = 0.5
REVIEW = ROOT / 'stage14/data/level_review/sense_level_review.csv'
SENSE_DBS = [ROOT / 'stage7/output/stage7.sqlite', ROOT / 'stage10/output/stage10_core220.sqlite']

LEVELS = ['B2', 'C1', 'C2']
FREQ_B2, FREQ_C1 = 30.0, 5.0
POS_TAG = {'verb': 'VB', 'noun': 'NN', 'adjective': 'JJ', 'adjective_satellite': 'JJ', 'adverb': 'RB'}
DERIVATIONAL = re.compile(r'(tion|sion|ment|ness|ity|ly|able|ible|ance|ence|ive|ous|ful|less|ism|ist|ize|ise)$')


def load_json(path):
    with path.open() as f:
        return json.load(f)


def word_forms(card):
    """The word and its inflections. The card lists derivatives alongside inflections; a form that
    adds a derivational suffix the base does not have is a different word, so it is left out."""
    base = card['word']['spelling'].lower()
    forms = {base}
    for item in card['word']['inflections_and_derivatives']:
        f = item['spelling'].lower()
        if ' ' in f:
            continue
        if DERIVATIONAL.search(f) and not DERIVATIONAL.search(base):
            continue
        forms.add(f)
    return forms


def corpus_frequency(forms_by_word):
    wanted = {f: w for w, forms in forms_by_word.items() for f in forms}
    counts = collections.Counter()
    total = 0
    con = sqlite3.connect(f'file:{CORPUS}?mode=ro', uri=True)
    for (text,) in con.execute("SELECT normalized_text FROM sentences WHERE acquisition_mode IN ('general_sample','literary_full_pass')"):
        toks = re.findall(r"[a-z]+", text.lower())
        total += len(toks)
        for t in toks:
            w = wanted.get(t)
            if w:
                counts[w] += 1
    con.close()
    return {w: counts[w] / total * 1e6 for w in forms_by_word}, total


def sense_sentence_counts():
    """{'general': Counter, 'all': Counter} of sentences per sense id ('wn::...')."""
    counts = {'general': collections.Counter(), 'all': collections.Counter()}
    for db in SENSE_DBS:
        con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
        con.execute(f"ATTACH DATABASE 'file:{CORPUS}?mode=ro' AS c6")
        sql = ("SELECT sd.final_sense_id, s.acquisition_mode FROM sense_disambiguation sd "
               "JOIN example_candidates c ON c.id = sd.candidate_id "
               "LEFT JOIN c6.sentences s ON s.sentence_id = c.sentence_id "
               "WHERE sd.final_status IN ('confirmed','sense_candidates') AND sd.final_sense_id IS NOT NULL")
        for sense, mode in con.execute(sql):
            counts['all']['wn::' + sense] += 1
            if mode == 'general_sample':
                counts['general']['wn::' + sense] += 1
        con.close()
    return counts


def basic_senses(headword_id, core_ids, counts):
    """(set of basic sense ids, top sense id, evidence label). The top sense may not be taught."""
    prefix = f'wn::{headword_id}::'
    for label in ('general', 'all'):
        own = {k: v for k, v in counts[label].items() if k.startswith(prefix)}
        if sum(own.values()) >= MIN_SENSE_EVIDENCE[label]:
            top = max(own, key=lambda k: (own[k], k in core_ids))
            basic = {top} | {k for k in core_ids if own.get(k, 0) >= BASIC_SHARE_OF_TOP * own[top]}
            return basic, top, label
    return {core_ids[0]}, core_ids[0], 'first_taught_sense'


LEXFILE_POS = {'1': 'noun', '2': 'verb', '3': 'adjective', '4': 'adverb', '5': 'adjective'}


def pos_of_sense_id(sense_id):
    m = re.search(r'__(\d)\.', sense_id)
    return LEXFILE_POS.get(m.group(1)) if m else None


def clamp(cefr):
    return {'A1': 'B2', 'A2': 'B2', 'B1': 'B2', 'B2': 'B2', 'C1': 'C1', 'C2': 'C2'}[cefr]


def freq_band(per_million):
    return 'B2' if per_million >= FREQ_B2 else 'C1' if per_million >= FREQ_C1 else 'C2'


def main():
    cards = load_json(BUNDLE)['cards']
    files = sorted(ENRICHMENT.glob('*.json'))
    docs = {p: load_json(p) for p in files}
    words = [w for d in docs.values() for w in d['words']]

    forms_by_word = {w['spelling']: word_forms(cards[w['headwordId']]) for w in words}
    freq, total_tokens = corpus_frequency(forms_by_word)
    sense_counts = sense_sentence_counts()
    analyzer = CEFRAnalyzer()

    def word_level(spelling, pos):
        """(level, cefrpy value, cefrpy source) for the word used as `pos`."""
        tag = POS_TAG.get(pos)
        cefr_pos = analyzer.get_word_pos_level_CEFR(spelling, tag) if tag else None
        cefr = cefr_pos or analyzer.get_average_word_level_CEFR(spelling)
        cefr = str(cefr) if cefr is not None else None
        band = freq_band(freq[spelling])
        if cefr is None:
            return band, None, None
        level = clamp(cefr)
        if abs(LEVELS.index(level) - LEVELS.index(band)) == 2:
            level = 'C1'
        return level, cefr, 'pos' if cefr_pos else 'average'

    reviewed = {}
    if REVIEW.exists():
        with REVIEW.open(encoding='utf-8-sig', newline='') as f:
            for row in csv.DictReader(f):
                lv = (row.get('reviewLevel') or '').strip().upper()
                if lv:
                    if lv not in LEVELS:
                        raise SystemExit(f"{REVIEW.name}: reviewLevel {lv!r} for {row.get('word')} is not one of {LEVELS}")
                    reviewed[row['senseId'].strip()] = lv

    for w in words:
        spelling = w['spelling']
        senses = w['coreSenses']
        core_ids = [s['senseId'] for s in senses]
        basic_ids, basic_id, basis = basic_senses(w['headwordId'], core_ids, sense_counts)
        basic_pos = next((s['pos'] for s in senses if s['senseId'] == basic_id), None) or pos_of_sense_id(basic_id)
        basic_level = word_level(spelling, basic_pos)[0]
        for s in senses:
            level, cefr, source = word_level(spelling, s['pos'])
            is_basic = s['senseId'] in basic_ids
            if is_basic:
                s['level'] = level
            else:
                s['level'] = LEVELS[min(max(LEVELS.index(level), LEVELS.index(basic_level)) + 1, 2)]
            s['levelEvidence'] = {
                'cefrpy': cefr,
                'cefrpySource': source,
                'corpusPerMillion': round(freq[spelling], 2),
                'frequencyBand': freq_band(freq[spelling]),
                'levelBeforePolysemy': level,
                'basicSenseId': basic_id,
                'basicSenseEvidence': basis,
                'rule': 'basic_sense' if is_basic else 'advanced_sense_plus_one',
            }
            if s['senseId'] in reviewed:
                s['level'] = reviewed[s['senseId']]
                s['levelEvidence']['rule'] = 'reviewed'

    # Tier: thirds of each level by sense frequency.
    all_senses = [(w, s) for w in words for s in w['coreSenses']]
    for w, s in all_senses:
        prefix = f"wn::{w['headwordId']}::"
        own = {k: v for k, v in sense_counts['all'].items() if k.startswith(prefix)}
        total = sum(own.values())
        n_core = len(w['coreSenses'])
        share = (own.get(s['senseId'], 0) + 0.5) / (total + 0.5 * n_core)
        s['levelEvidence']['senseFrequencyPerMillion'] = round(freq[w['spelling']] * share, 3)
    for level in LEVELS:
        group = sorted((s for _, s in all_senses if s['level'] == level),
                       key=lambda s: (-s['levelEvidence']['senseFrequencyPerMillion'], s['senseId']))
        for i, s in enumerate(group):
            s['tier'] = f"{level}_{i * 3 // len(group) + 1}"

    for p, d in docs.items():
        p.write_text(json.dumps(d, ensure_ascii=False, indent=2))

    tiers = collections.Counter(s['tier'] for w in words for s in w['coreSenses'])
    dist = collections.Counter(s['level'] for w in words for s in w['coreSenses'])
    n = sum(dist.values())
    print(json.dumps({'senses': n, 'corpusTokens': total_tokens,
                      'distribution': {k: {'count': dist[k], 'share': round(dist[k] / n, 3)} for k in LEVELS},
                      'tiers': dict(sorted(tiers.items()))}, indent=1))


if __name__ == '__main__':
    main()
