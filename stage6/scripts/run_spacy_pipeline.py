"""Stage 6 section 5: spaCy analysis pipeline. Uses nlp.pipe for batched/streaming processing
-- the full corpus is never loaded into memory as Doc objects at once; sentences are read from
sqlite in chunks and results written back in chunks. A `processed_sentences` table records which
sentence_ids are done, so re-running after an interruption skips completed work (checkpoint).

Each ingested row in `sentences` is treated as one analysis unit. If spaCy's own sentencizer
finds the unit actually contains more than one grammatical sentence, that is recorded as a
quality_flags note (multi_sentence_unit:N) rather than restructuring the table -- a deliberate
scope simplification documented in stage6/README.md.
"""
import json
import sqlite3
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS token_analysis (
  id TEXT PRIMARY KEY, sentence_id TEXT NOT NULL, token_index INTEGER NOT NULL,
  surface_form TEXT NOT NULL, lemma TEXT NOT NULL, pos TEXT NOT NULL, tag TEXT NOT NULL,
  morph TEXT, dep TEXT NOT NULL, head_token_index INTEGER NOT NULL,
  char_start INTEGER NOT NULL, char_end INTEGER NOT NULL,
  is_entity INTEGER NOT NULL, entity_label TEXT, is_sentence_root INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS noun_chunks (
  id TEXT PRIMARY KEY, sentence_id TEXT NOT NULL, text TEXT NOT NULL,
  start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, root_token_index INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS processed_sentences (
  sentence_id TEXT PRIMARY KEY, token_count INTEGER NOT NULL, subsentence_count INTEGER NOT NULL,
  processed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_token_analysis_sentence ON token_analysis(sentence_id);
CREATE INDEX IF NOT EXISTS idx_noun_chunks_sentence ON noun_chunks(sentence_id);
"""


def _id(*parts):
    import hashlib
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def build(con, nlp, batch_size=500, n_process=1, limit=None, progress_every=5000):
    con.executescript(SCHEMA)
    done = {r[0] for r in con.execute('SELECT sentence_id FROM processed_sentences')}
    query = 'SELECT sentence_id, original_text FROM sentences'
    all_rows = con.execute(query).fetchall()
    todo = [(sid, text) for sid, text in all_rows if sid not in done]
    if limit:
        todo = todo[:limit]

    report = {'already_done_at_start': len(done), 'to_process_this_run': len(todo)}
    start = time.time()
    processed = 0
    token_buf, chunk_buf, done_buf = [], [], []

    def flush():
        nonlocal token_buf, chunk_buf, done_buf
        con.executemany('INSERT OR IGNORE INTO token_analysis VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', token_buf)
        con.executemany('INSERT OR IGNORE INTO noun_chunks VALUES (?,?,?,?,?,?)', chunk_buf)
        con.executemany('INSERT OR IGNORE INTO processed_sentences VALUES (?,?,?,?)', done_buf)
        con.commit()
        token_buf, chunk_buf, done_buf = [], [], []

    texts = (text for _sid, text in todo)
    sids = [sid for sid, _text in todo]
    from datetime import datetime, timezone
    for i, doc in enumerate(nlp.pipe(texts, batch_size=batch_size, n_process=n_process)):
        sid = sids[i]
        sub_sentences = list(doc.sents)
        for tok in doc:
            token_buf.append((
                _id(sid, tok.i), sid, tok.i, tok.text, tok.lemma_, tok.pos_, tok.tag_,
                str(tok.morph) or None, tok.dep_, tok.head.i, tok.idx, tok.idx + len(tok.text),
                int(tok.ent_type_ != ''), tok.ent_type_ or None, int(tok.dep_ == 'ROOT')))
        for chunk in doc.noun_chunks:
            chunk_buf.append((_id(sid, chunk.start, chunk.end), sid, chunk.text,
                               chunk.start_char, chunk.end_char, chunk.root.i))
        done_buf.append((sid, len(doc), len(sub_sentences), datetime.now(timezone.utc).isoformat()))
        processed += 1
        if processed % 2000 == 0:
            flush()
        if processed % progress_every == 0:
            elapsed = time.time() - start
            print(f'  진행: {processed}/{len(todo)} ({processed/elapsed:.1f} 문장/초)', flush=True)
    flush()

    # mark quality_flags for multi-sentence units (read back what we just wrote)
    multi = con.execute(
        'SELECT sentence_id, subsentence_count FROM processed_sentences WHERE subsentence_count > 1'
        ' AND sentence_id IN (' + ','.join('?' * len(sids)) + ')', sids).fetchall() if sids else []
    for sid, n in multi:
        con.execute("UPDATE sentences SET quality_flags = COALESCE(quality_flags || ';', '') || ? "
                    "WHERE sentence_id = ?", (f'multi_sentence_unit:{n}', sid))
    con.commit()

    elapsed = time.time() - start
    report.update({
        'processed_this_run': processed, 'elapsed_seconds': round(elapsed, 1),
        'sentences_per_second': round(processed / elapsed, 1) if elapsed > 0 else None,
        'multi_sentence_units_flagged': len(multi),
    })
    return report


if __name__ == '__main__':
    import argparse
    import spacy
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus.sqlite'))
    parser.add_argument('--model', default='en_core_web_sm')
    parser.add_argument('--batch-size', type=int, default=500)
    parser.add_argument('--n-process', type=int, default=1)
    parser.add_argument('--limit', type=int, default=None)
    args = parser.parse_args()

    con = sqlite3.connect(args.db)
    nlp = spacy.load(args.model)
    rep = build(con, nlp, batch_size=args.batch_size, n_process=args.n_process, limit=args.limit)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
