"""Stage 6B section 9: extends Stage 6's quality assessment (same structural-signal-only
approach, no fabricated naturalness/modernity score) with self-containedness (a cheap
within-sentence proxy: does the sentence open with a 3rd-person pronoun with no noun/name
earlier in the SAME sentence to resolve it against -- true cross-sentence coreference is out of
scope) and era (from document pub_year/author_death_year for literary text; Tatoeba/Wiktionary
default to 'contemporary'). Exact-duplicate detection already happened at ingestion via
content_hash; near-duplicate/MMR selection is explicitly Stage 7's job, not reimplemented here.
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

PRONOUNS_3P = {'he', 'she', 'it', 'they', 'him', 'her', 'them', 'his', 'their', 'its'}


def load_config(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def assess(con, cfg):
    garbled_re = re.compile(cfg['html_or_garbled_pattern'])
    non_latin_re = re.compile('[' + ''.join(cfg['non_latin_script_ranges']) + ']')

    sent_text = dict(con.execute('SELECT sentence_id, normalized_text FROM sentences'))
    doc_of_sentence = dict(con.execute('SELECT sentence_id, document_id FROM sentences'))
    doc_meta = {r[0]: r for r in con.execute(
        'SELECT document_id, publication_date, author_death_year FROM documents')}
    tokens_by_sentence = {}
    for sid, idx, surface, lemma, pos in con.execute(
            "SELECT sentence_id, token_index, surface_form, lemma, pos FROM token_analysis"):
        tokens_by_sentence.setdefault(sid, []).append((idx, surface, lemma, pos))

    rows = []
    counts = {'too_short_fragment': 0, 'short_form': 0, 'preferred_range': 0, 'too_long': 0,
              'quality_pass': 0, 'quality_fail': 0, 'era_pre_1990': 0, 'era_contemporary_or_unknown': 0}
    for sid, toks in tokens_by_sentence.items():
        toks.sort()
        text = sent_text.get(sid, '')
        content_toks = [t for t in toks if t[3] not in ('PUNCT', 'SPACE')]
        n = len(content_toks)
        pmin, pmax = cfg['token_count']['preferred_min'], cfg['token_count']['preferred_max']

        ends_terminal = bool(re.search(r'[.!?]["\')\]]*$', text.strip()))
        has_predicate = any(p in ('VERB', 'AUX') for _i, _s, _l, p in toks)
        if pmin <= n <= pmax:
            cat = 'preferred_range'
        elif n > pmax:
            cat = 'too_long'
        elif n >= cfg['token_count']['short_form_min'] and ends_terminal:
            cat = 'short_form'
        else:
            cat = 'too_short_fragment'

        has_garbled = bool(garbled_re.search(text))
        propn = sum(1 for _i, _s, _l, p in content_toks if p == 'PROPN')
        propn_ratio = propn / n if n else 0.0
        excess_propn = propn_ratio > cfg['excessive_proper_noun_ratio_threshold']
        special_chars = sum(1 for ch in text if not (ch.isalnum() or ch.isspace() or ch in ".,!?'\"-;:()"))
        special_ratio = special_chars / max(len(text), 1)
        excess_special = special_ratio > cfg['special_char_ratio_threshold']
        lang_mix = bool(non_latin_re.search(text))

        first_content = content_toks[0] if content_toks else None
        opens_with_bare_pronoun = bool(first_content and first_content[2].lower() in PRONOUNS_3P)
        has_local_referent_before = False  # by construction nothing precedes the first token
        self_contained = not opens_with_bare_pronoun
        pronoun_ratio = sum(1 for t in content_toks if t[2].lower() in PRONOUNS_3P) / n if n else 0.0

        doc_id = doc_of_sentence.get(sid)
        meta = doc_meta.get(doc_id)
        era = 'contemporary_or_unknown'
        if meta:
            pub_date, death_year = meta[1], meta[2]
            try:
                if pub_date and int(pub_date) < 1990:
                    era = 'pre_1990'
            except (ValueError, TypeError):
                pass

        flags = []
        if has_garbled: flags.append('html_or_garbled')
        if excess_propn: flags.append('excessive_proper_nouns')
        if excess_special: flags.append('excessive_special_chars')
        if lang_mix: flags.append('suspected_language_mixing')
        if not has_predicate and cat != 'short_form': flags.append('no_clear_predicate')
        if not ends_terminal: flags.append('no_terminal_punctuation')
        if not self_contained: flags.append('opens_with_unresolved_pronoun')
        if cat == 'too_short_fragment': flags.append('too_short_fragment')
        if cat == 'too_long': flags.append('too_long')
        if era == 'pre_1990': flags.append('era_pre_1990')

        quality_pass = not (has_garbled or excess_propn or excess_special or lang_mix or
                             cat == 'too_short_fragment')
        counts[cat] += 1
        counts['quality_pass' if quality_pass else 'quality_fail'] += 1
        counts['era_pre_1990' if era == 'pre_1990' else 'era_contemporary_or_unknown'] += 1
        rows.append((sid, cat, int(has_garbled), round(propn_ratio, 3), int(excess_propn),
                      round(special_ratio, 3), int(excess_special), int(has_predicate),
                      int(lang_mix), int(ends_terminal), int(self_contained), round(pronoun_ratio, 3),
                      int(quality_pass), json.dumps(flags, ensure_ascii=False)))

    con.executemany('INSERT OR IGNORE INTO quality_assessment VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    for sid, *_rest, flags_json in rows:
        flags = json.loads(flags_json)
        if flags:
            con.execute("UPDATE sentences SET quality_flags = COALESCE(quality_flags || ';', '') || ? "
                        "WHERE sentence_id=?", (';'.join(flags), sid))
    con.commit()
    return counts


if __name__ == '__main__':
    import argparse
    import sqlite3
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--config', type=Path, default=Path('config/quality_filters.json'))
    args = parser.parse_args()
    con = sqlite3.connect(args.db)
    cfg = load_config(args.config)
    rep = assess(con, cfg)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
