"""Stage 6 section 6: sentence quality assessment. Every flag here is a directly observable
structural signal (token count, character patterns, POS ratios, presence of a predicate) --
no naturalness, modernity, or fluency score is invented, per explicit task constraint. Short
conversational fragments are a separate preserved category, not a failure.
"""
import json
import re
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS quality_assessment (
  sentence_id TEXT PRIMARY KEY,
  token_count_category TEXT NOT NULL CHECK (token_count_category IN
    ('too_short_fragment','short_form','preferred_range','too_long')),
  has_html_or_garbled INTEGER NOT NULL, proper_noun_ratio REAL NOT NULL,
  excessive_proper_nouns INTEGER NOT NULL, special_char_ratio REAL NOT NULL,
  excessive_special_chars INTEGER NOT NULL, has_predicate INTEGER NOT NULL,
  suspected_language_mixing INTEGER NOT NULL, ends_with_terminal_punct INTEGER NOT NULL,
  quality_pass INTEGER NOT NULL, flags_json TEXT NOT NULL
);
"""


def load_config(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def assess(con, cfg):
    con.executescript(SCHEMA)
    garbled_re = re.compile(cfg['html_or_garbled_pattern'])
    non_latin_re = re.compile('[' + ''.join(cfg['non_latin_script_ranges']) + ']')

    sent_text = dict(con.execute('SELECT sentence_id, original_text FROM sentences'))
    tokens_by_sentence = {}
    for sid, idx, surface, pos in con.execute(
            "SELECT sentence_id, token_index, surface_form, pos FROM token_analysis"):
        tokens_by_sentence.setdefault(sid, []).append((idx, surface, pos))

    rows = []
    counts = {'too_short_fragment': 0, 'short_form': 0, 'preferred_range': 0, 'too_long': 0,
              'quality_pass': 0, 'quality_fail': 0}
    for sid, toks in tokens_by_sentence.items():
        toks.sort()
        text = sent_text.get(sid, '')
        content_toks = [t for t in toks if t[2] not in ('PUNCT', 'SPACE')]
        n = len(content_toks)
        pmin, pmax = cfg['token_count']['preferred_min'], cfg['token_count']['preferred_max']

        ends_terminal = bool(re.search(r'[.!?]["\')\]]*$', text.strip()))
        has_predicate = any(p in ('VERB', 'AUX') for _i, _s, p in toks)
        if pmin <= n <= pmax:
            cat = 'preferred_range'
        elif n > pmax:
            cat = 'too_long'
        elif n >= cfg['token_count']['short_form_min'] and ends_terminal and has_predicate:
            cat = 'short_form'
        elif n >= cfg['token_count']['short_form_min'] and ends_terminal and not has_predicate:
            cat = 'short_form'  # imperatives/exclamations without an overt predicate still kept
        else:
            cat = 'too_short_fragment'

        has_garbled = bool(garbled_re.search(text))
        propn = sum(1 for _i, _s, p in content_toks if p == 'PROPN')
        propn_ratio = propn / n if n else 0.0
        excess_propn = propn_ratio > cfg['excessive_proper_noun_ratio_threshold']
        special_chars = sum(1 for ch in text if not (ch.isalnum() or ch.isspace() or ch in ".,!?'\"-;:()"))
        special_ratio = special_chars / max(len(text), 1)
        excess_special = special_ratio > cfg['special_char_ratio_threshold']
        lang_mix = bool(non_latin_re.search(text))

        flags = []
        if has_garbled: flags.append('html_or_garbled')
        if excess_propn: flags.append('excessive_proper_nouns')
        if excess_special: flags.append('excessive_special_chars')
        if lang_mix: flags.append('suspected_language_mixing')
        if not has_predicate and cat not in ('short_form',): flags.append('no_clear_predicate')
        if not ends_terminal: flags.append('no_terminal_punctuation')
        if cat == 'too_short_fragment': flags.append('too_short_fragment')
        if cat == 'too_long': flags.append('too_long')

        quality_pass = not (has_garbled or excess_propn or excess_special or lang_mix or
                             cat == 'too_short_fragment')
        counts[cat] += 1
        counts['quality_pass' if quality_pass else 'quality_fail'] += 1
        rows.append((sid, cat, int(has_garbled), round(propn_ratio, 3), int(excess_propn),
                      round(special_ratio, 3), int(excess_special), int(has_predicate),
                      int(lang_mix), int(ends_terminal), int(quality_pass),
                      json.dumps(flags, ensure_ascii=False)))

    con.executemany('INSERT OR IGNORE INTO quality_assessment VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)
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
    parser.add_argument('--db', type=Path, default=Path('output/corpus.sqlite'))
    parser.add_argument('--config', type=Path, default=Path('config/quality_filters.json'))
    args = parser.parse_args()
    con = sqlite3.connect(args.db)
    cfg = load_config(args.config)
    rep = assess(con, cfg)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
