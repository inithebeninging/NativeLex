"""Stage 5B: CMUdict pronunciation linking only (ARPAbet phonemes + stress digits). No
pronunciation-scoring, forced alignment, or speech-recognition feature is built here, per
task constraints -- this is a read-only lookup table and nothing else.
"""
import re

SCHEMA = """
CREATE TABLE IF NOT EXISTS cmudict_entries (
  id TEXT PRIMARY KEY, headword_spelling TEXT NOT NULL, variant_index INTEGER NOT NULL,
  phonemes TEXT NOT NULL, stress_pattern TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS headword_cmudict_matches (
  headword_id TEXT NOT NULL, cmudict_id TEXT NOT NULL REFERENCES cmudict_entries(id),
  match_method TEXT NOT NULL CHECK (match_method IN ('exact_spelling', 'casefold_candidate')),
  PRIMARY KEY (headword_id, cmudict_id)
);
CREATE INDEX IF NOT EXISTS idx_cmudict_entries_spelling ON cmudict_entries(headword_spelling);
"""

VARIANT_RE = re.compile(r'^(.*)\((\d+)\)$')


def _parse_line(line):
    parts = line.rstrip('\n').split(' ', 1)
    if len(parts) != 2:
        return None
    raw_word, phoneme_str = parts
    m = VARIANT_RE.match(raw_word)
    base, variant = (m.group(1), int(m.group(2))) if m else (raw_word, 1)
    phonemes = phoneme_str.split()
    stress = ''.join(ch for p in phonemes for ch in p if ch.isdigit())
    return base, variant, ' '.join(phonemes), stress


def build(dst, dict_path, report):
    dst.executescript(SCHEMA)
    spellings = {r[0] for r in dst.execute('SELECT spelling FROM stage4_headwords')}
    casefolds = {}
    for spelling in spellings:
        casefolds.setdefault(spelling.casefold(), []).append(spelling)
    spelling_to_headword = dict(dst.execute('SELECT spelling, id FROM stage4_headwords'))

    entry_rows, match_rows = [], []
    total_lines = 0
    with dict_path.open(encoding='utf-8') as stream:
        for line in stream:
            if not line.strip() or line.startswith(';;;'):
                continue
            total_lines += 1
            parsed = _parse_line(line)
            if not parsed:
                continue
            base, variant, phonemes, stress = parsed
            entry_id = f'{base}::{variant}'
            entry_rows.append((entry_id, base, variant, phonemes, stress))

            matched = []
            if base in spellings:
                matched.append(('exact_spelling', base))
            for alt in casefolds.get(base.casefold(), []):
                if alt != base:
                    matched.append(('casefold_candidate', alt))
            for method, alt in matched:
                match_rows.append((spelling_to_headword[alt], entry_id, method))

    cur = dst.cursor()
    cur.executemany('INSERT OR IGNORE INTO cmudict_entries VALUES (?,?,?,?,?)', entry_rows)
    cur.executemany('INSERT OR IGNORE INTO headword_cmudict_matches VALUES (?,?,?)', match_rows)
    dst.commit()

    report['cmudict'] = {
        'total_lines': total_lines, 'entries_loaded': len(entry_rows),
        'headwords_matched_exact': len({r[0] for r in match_rows if r[2] == 'exact_spelling'}),
        'headwords_matched_casefold_only': len(
            {r[0] for r in match_rows if r[2] == 'casefold_candidate'} -
            {r[0] for r in match_rows if r[2] == 'exact_spelling'}),
    }
