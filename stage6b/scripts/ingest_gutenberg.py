"""Stage 6B literary corpus: Gutenberg plain-text books -> book/chapter/paragraph/sentence
structure, with header/footer/TOC stripped, full chapter text stored separately from the
individual example sentences extracted from it, dialogue-vs-narrative paragraphs flagged by a
simple quote-mark heuristic, and archaic-vocabulary sentences flagged using Stage 5B's own
Kaikki-derived archaic tag (read-only ATTACH, no new judgement invented).
"""
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from normalize import normalize_with_offsets  # noqa: E402

START_RE = re.compile(r'\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*', re.I)
END_RE = re.compile(r'\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*', re.I)
CHAPTER_HEADING_RE = re.compile(
    r'^(CHAPTER|Chapter|PART|Part|BOOK|Book)\s+([IVXLCDM]+|[0-9]+|[A-Za-z]+)\b'  # title may trail
    r'|^\s*([IVXLCDM]+|[0-9]+)\.?\s*$')  # or a bare (roman) numeral alone on its own line


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def strip_boilerplate(raw_text):
    start_m = START_RE.search(raw_text)
    end_m = END_RE.search(raw_text)
    body = raw_text[start_m.end():end_m.start()] if (start_m and end_m) else raw_text
    return body.strip('\n ')


def split_chapters(body, min_chapter_chars=300):
    lines = body.split('\n')
    candidates = [i for i, line in enumerate(lines) if CHAPTER_HEADING_RE.match(line)]
    # A table-of-contents listing produces runs of adjacent heading-like lines with almost no
    # text between them; real chapters have substantial body text before the next heading.
    # Keep only candidates whose following span clears min_chapter_chars.
    chapter_starts = []
    for idx, start in enumerate(candidates):
        end = candidates[idx + 1] if idx + 1 < len(candidates) else len(lines)
        span_len = len('\n'.join(lines[start:end]))
        if span_len >= min_chapter_chars:
            chapter_starts.append(start)
    if len(chapter_starts) < 2:
        return [(None, body)]
    chapters = []
    for idx, start in enumerate(chapter_starts):
        end = chapter_starts[idx + 1] if idx + 1 < len(chapter_starts) else len(lines)
        title = lines[start].strip()
        text = '\n'.join(lines[start:end]).strip('\n ')
        chapters.append((title, text))
    return chapters


def split_paragraphs(chapter_text):
    raw_paras = re.split(r'\n\s*\n', chapter_text)
    out, offset = [], 0
    for p in raw_paras:
        start = chapter_text.index(p, offset) if p in chapter_text[offset:] else offset
        para = ' '.join(p.split())
        if para:
            out.append((para, start))
        offset = start + len(p)
    return out


def build(con, nlp, catalog_path, books_dir, archaic_headwords, report):
    from schema import init_db
    init_db(con)
    now = datetime.now(timezone.utc).isoformat()
    con.execute('INSERT OR IGNORE INTO corpus_sources VALUES (?,?,?,?,?,?,?,?)', (
        'gutenberg', 'Project Gutenberg (plain text editions)', 'https://www.gutenberg.org/',
        'retrieved 2026-12-15', 'Public domain (US); region varies by author death year',
        'us_only_confirmed',
        'Project Gutenberg volunteers and original authors; per-book credits recorded in documents.author',
        now))
    con.commit()

    catalog = json.loads(Path(catalog_path).read_text(encoding='utf-8'))
    book_stats = []
    for book in catalog:
        bid = book['id']
        raw = (Path(books_dir) / f'pg{bid}.txt').read_text(encoding='utf-8')
        body = strip_boilerplate(raw)
        chapters = split_chapters(body)

        sentence_rows, token_rows, chunk_rows, proc_rows, ft_rows, era_rows = [], [], [], [], [], []
        global_order = 0
        for chap_idx, (chap_title, chap_text) in enumerate(chapters):
            ft_rows.append((_id('ft', bid, chap_idx), str(bid), chap_idx, chap_title, chap_text))
            paragraphs = split_paragraphs(chap_text)
            for para_idx, (para_text, para_offset) in enumerate(paragraphs):
                is_dialogue = bool(re.search(r'["“]', para_text))
                doc = nlp(para_text)
                for sent in doc.sents:
                    norm, offmap = normalize_with_offsets(sent.text)
                    content_hash = hashlib.sha256(norm.casefold().encode()).hexdigest()[:24]
                    sid = _id('gb', bid, chap_idx, para_idx, sent.start_char)
                    doc_id = _id('gbdoc', bid, chap_idx)
                    sentence_rows.append((
                        sid, doc_id, sent.text, norm, json.dumps(offmap), sent.start_char,
                        sent.end_char, para_idx, global_order, len(sent), 'dialogue' if is_dialogue else None,
                        content_hash, 'literary_full_pass'))
                    global_order += 1
                    archaic_hits = []
                    for tok in sent:
                        token_rows.append((
                            _id(sid, tok.i - sent.start), sid, tok.i - sent.start, tok.text,
                            tok.lemma_, tok.pos_, tok.tag_, str(tok.morph) or None, tok.dep_,
                            tok.head.i - sent.start if sent.start <= tok.head.i < sent.end else -1,
                            tok.idx - sent.start_char, tok.idx - sent.start_char + len(tok.text),
                            int(tok.ent_type_ != ''), tok.ent_type_ or None, int(tok.dep_ == 'ROOT')))
                        if tok.text in archaic_headwords:
                            archaic_hits.append(tok.text)
                    for chunk in sent.noun_chunks:
                        chunk_rows.append((_id(sid, chunk.start, chunk.end), sid, chunk.text,
                                            chunk.start_char - sent.start_char,
                                            chunk.end_char - sent.start_char, chunk.root.i - sent.start))
                    proc_rows.append((sid, len(sent), 1, now))
                    if archaic_hits:
                        era_rows.append((sid, len(archaic_hits), json.dumps(archaic_hits, ensure_ascii=False)))

        doc_rows = [(_id('gbdoc', bid, ci), 'gutenberg', book['title'], book['author'],
                     str(book['pub_year']), book['author_death_year'], book['genre'],
                     'literary_narrative', 'en-US/en-GB', f'pg{bid}#chapter_{ci}',
                     f'books/pg{bid}.txt#chapter_{ci}', 1, str(bid), ci)
                    for ci in range(len(chapters))]
        con.executemany('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', doc_rows)
        con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', sentence_rows)
        con.executemany('INSERT OR IGNORE INTO token_analysis VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', token_rows)
        con.executemany('INSERT OR IGNORE INTO noun_chunks VALUES (?,?,?,?,?,?)', chunk_rows)
        con.executemany('INSERT OR IGNORE INTO processed_sentences VALUES (?,?,?,?)', proc_rows)
        con.executemany('INSERT OR IGNORE INTO book_full_text VALUES (?,?,?,?,?)', ft_rows)
        con.executemany('INSERT OR IGNORE INTO lexical_era_flags VALUES (?,?,?)', era_rows)
        con.commit()

        book_stats.append({'id': bid, 'title': book['title'], 'author': book['author'],
                            'chapters_detected': len(chapters), 'paragraphs': sum(
                                len(split_paragraphs(c[1])) for c in chapters),
                            'sentences': len(sentence_rows), 'archaic_flagged_sentences': len(era_rows)})

    report['gutenberg'] = {'books': len(catalog), 'per_book': book_stats,
                            'total_sentences': sum(b['sentences'] for b in book_stats)}


if __name__ == '__main__':
    import argparse
    import sqlite3
    import spacy
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--catalog', type=Path, default=Path('corpus_sources/gutenberg_catalog.json'))
    parser.add_argument('--books-dir', type=Path, default=Path('books'))
    parser.add_argument('--stage5b-db', type=Path,
                         default=Path(__file__).resolve().parent.parent.parent / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    args = parser.parse_args()
    nlp = spacy.load('en_core_web_sm')
    con = sqlite3.connect(args.db, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b_db.resolve()}?mode=ro' AS s5b")
    # Deliberately the NARROW set (all direct senses archaic/obsolete, 485 headwords in Stage5B)
    # rather than the broad sense-level '고어_폐어' tag (9,409 headwords) -- the broad tag just
    # means "has some archaic sense somewhere" (e.g. 'American' has one archaic/historical sense
    # but is overwhelmingly used in its ordinary modern sense), which would wrongly flag nearly
    # every sentence. This mirrors the same single-sense-taints-the-whole-word fix already
    # applied in Stage 5C.
    archaic_headwords = {r[0] for r in con.execute(
        "SELECT h.spelling FROM s5b.precise_filter_decision d JOIN s5b.stage4_headwords h ON h.id=d.headword_id "
        "WHERE d.decision_detail='사실상_사용되지_않는_고어_폐어'")}
    rep = {}
    build(con, nlp, args.catalog, args.books_dir, archaic_headwords, rep)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2)[:4000])
