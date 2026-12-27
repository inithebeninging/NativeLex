"""Stage 6 section 8: Expression Pool occurrence evidence only -- no PMI, no collocation
strength, no final selection (explicitly deferred to Stage 7). Two independent evidence types:

1. Contiguous multi-word matches: Stage 5B's kaikki_multiword_entries (225,783 candidates,
   already restricted there to phrases whose every token is in our own headword pool) are
   matched against the corpus token stream as exact lemma n-grams (bigram/trigram). This finds
   literal continuous phrase occurrences (fixed expressions, noun+noun compounds, etc.).

2. Dependency-pattern occurrences: read directly from token_analysis (already computed by
   spaCy, no re-parsing) for the 6 structural types the task asks to prepare for --
   verb+particle (separable phrasal verb signal, dep='prt'), verb+prep, verb+dobj, noun+prep,
   adj+noun (amod), adv+adj (advmod on an ADJ head). These are occurrence evidence for Stage 7's
   future ranking, not a judgement that any given pair is a "real" collocation yet.
"""
import json
from collections import defaultdict
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS expression_occurrences (
  id TEXT PRIMARY KEY, expression_id TEXT NOT NULL, phrase TEXT NOT NULL,
  sentence_id TEXT NOT NULL, start_token_index INTEGER NOT NULL, end_token_index INTEGER NOT NULL,
  matched_surface TEXT NOT NULL, match_type TEXT NOT NULL CHECK (match_type IN
    ('contiguous_lemma_ngram'))
);
CREATE INDEX IF NOT EXISTS idx_expr_occ_expression ON expression_occurrences(expression_id);
CREATE INDEX IF NOT EXISTS idx_expr_occ_sentence ON expression_occurrences(sentence_id);

CREATE TABLE IF NOT EXISTS dependency_pattern_occurrences (
  id TEXT PRIMARY KEY, sentence_id TEXT NOT NULL,
  pattern_type TEXT NOT NULL CHECK (pattern_type IN
    ('verb_particle','verb_prep','verb_dobj','noun_prep','adj_noun','adv_adj')),
  head_token_index INTEGER NOT NULL, dependent_token_index INTEGER NOT NULL,
  head_lemma TEXT NOT NULL, dependent_lemma TEXT NOT NULL,
  head_headword_id TEXT, dependent_headword_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_dep_pattern_sentence ON dependency_pattern_occurrences(sentence_id);
CREATE INDEX IF NOT EXISTS idx_dep_pattern_type ON dependency_pattern_occurrences(pattern_type);
"""


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def build_contiguous_matches(con, report, max_ngram=3):
    con.executescript(SCHEMA)
    phrases = con.execute('SELECT id, phrase FROM s5b.kaikki_multiword_entries').fetchall()
    ngram_index = defaultdict(list)
    for pid, phrase in phrases:
        tokens = tuple(t.casefold() for t in phrase.split(' '))
        if 2 <= len(tokens) <= max_ngram:
            ngram_index[tokens].append((pid, phrase))

    sentences = defaultdict(list)
    for sid, tok_idx, surface, lemma, pos in con.execute(
            "SELECT sentence_id, token_index, surface_form, lemma, pos FROM token_analysis "
            "WHERE pos NOT IN ('PUNCT','SPACE')"):
        sentences[sid].append((tok_idx, surface, lemma))

    rows, matched_phrase_ids = [], set()
    for sid, toks in sentences.items():
        toks.sort()
        lemmas = [t[2].casefold() for t in toks]
        for n in (2, 3):
            for i in range(len(toks) - n + 1):
                key = tuple(lemmas[i:i + n])
                for pid, phrase in ngram_index.get(key, []):
                    start_idx, end_idx = toks[i][0], toks[i + n - 1][0]
                    surface_span = ' '.join(toks[i + k][1] for k in range(n))
                    rows.append((_id('expr', sid, start_idx, pid), pid, phrase, sid, start_idx,
                                 end_idx, surface_span, 'contiguous_lemma_ngram'))
                    matched_phrase_ids.add(pid)
        if len(rows) >= 5000:
            con.executemany('INSERT OR IGNORE INTO expression_occurrences VALUES (?,?,?,?,?,?,?,?)', rows)
            con.commit()
            rows = []
    con.executemany('INSERT OR IGNORE INTO expression_occurrences VALUES (?,?,?,?,?,?,?,?)', rows)
    con.commit()
    report['expression_contiguous'] = {
        'candidate_phrases_total': len(phrases),
        'candidate_phrases_as_2_or_3_grams': sum(len(v) for v in ngram_index.values()),
        'phrases_with_at_least_one_occurrence': len(matched_phrase_ids),
        'occurrence_rows': con.execute('SELECT COUNT(*) FROM expression_occurrences').fetchone()[0],
    }


PATTERN_RULES = [
    ('verb_particle', lambda h, d: h[4] in ('VERB', 'AUX') and d[5] == 'prt'),
    ('verb_prep', lambda h, d: h[4] in ('VERB', 'AUX') and d[5] == 'prep'),
    ('verb_dobj', lambda h, d: h[4] in ('VERB', 'AUX') and d[5] == 'dobj'),
    ('noun_prep', lambda h, d: h[4] in ('NOUN', 'PROPN') and d[5] == 'prep'),
    ('adj_noun', lambda h, d: h[4] in ('NOUN', 'PROPN') and d[5] == 'amod'),
    ('adv_adj', lambda h, d: h[4] == 'ADJ' and d[5] == 'advmod'),
]


def build_dependency_patterns(con, report):
    spelling_to_hid = dict(con.execute('SELECT spelling, id FROM s5b.stage4_headwords'))
    by_sentence = defaultdict(dict)
    for sid, tok_idx, surface, lemma, pos, dep, head_idx in con.execute(
            "SELECT sentence_id, token_index, surface_form, lemma, pos, dep, head_token_index FROM token_analysis"):
        by_sentence[sid][tok_idx] = (surface, lemma, pos, dep, head_idx)

    rows, counts = [], defaultdict(int)
    for sid, toks in by_sentence.items():
        for tok_idx, (surface, lemma, pos, dep, head_idx) in toks.items():
            if head_idx == tok_idx or head_idx not in toks:
                continue
            head = toks[head_idx]
            head_tuple = (head[0], head[1], 0, 0, head[2], head[3])
            dep_tuple = (surface, lemma, 0, 0, pos, dep)
            for pattern_type, rule in PATTERN_RULES:
                if rule(head_tuple, dep_tuple):
                    rows.append((
                        _id('dep', sid, head_idx, tok_idx, pattern_type), sid, pattern_type,
                        head_idx, tok_idx, head[1], lemma,
                        spelling_to_hid.get(head[1]), spelling_to_hid.get(lemma)))
                    counts[pattern_type] += 1
        if len(rows) >= 5000:
            con.executemany('INSERT OR IGNORE INTO dependency_pattern_occurrences VALUES '
                             '(?,?,?,?,?,?,?,?,?)', rows)
            con.commit()
            rows = []
    con.executemany('INSERT OR IGNORE INTO dependency_pattern_occurrences VALUES (?,?,?,?,?,?,?,?,?)', rows)
    con.commit()
    report['dependency_patterns'] = dict(counts)


def build(con, report):
    build_contiguous_matches(con, report)
    build_dependency_patterns(con, report)


if __name__ == '__main__':
    import argparse
    import sqlite3
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus.sqlite'))
    parser.add_argument('--stage5b-db', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    args = parser.parse_args()
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    rep = {}
    build(con, rep)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
