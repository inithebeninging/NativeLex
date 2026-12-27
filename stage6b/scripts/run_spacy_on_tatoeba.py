"""Stage 6B: spaCy pass over the newly-ingested Tatoeba sentences (general_sample +
targeted_acquisition). Runs on normalized_text (not original_text) per section 5 -- char offsets
in token_analysis are normalized-text-relative; sentences.offset_map_json recovers the original
substring for any span. Literary (Gutenberg) sentences already got their token_analysis directly
in ingest_gutenberg.py, so this script only processes rows missing from processed_sentences.
"""
import json
import time
from pathlib import Path


def build(con, nlp, batch_size=1000, n_process=4, progress_every=20000):
    import hashlib

    def _id(*parts):
        return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]

    done = {r[0] for r in con.execute('SELECT sentence_id FROM processed_sentences')}
    todo = con.execute(
        "SELECT sentence_id, normalized_text FROM sentences WHERE acquisition_mode != 'literary_full_pass'"
    ).fetchall()
    todo = [(sid, text) for sid, text in todo if sid not in done]
    report = {'already_done': len(done), 'to_process': len(todo)}
    start = time.time()
    token_buf, chunk_buf, done_buf, processed = [], [], [], 0

    def flush():
        nonlocal token_buf, chunk_buf, done_buf
        con.executemany('INSERT OR IGNORE INTO token_analysis VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', token_buf)
        con.executemany('INSERT OR IGNORE INTO noun_chunks VALUES (?,?,?,?,?,?)', chunk_buf)
        con.executemany('INSERT OR IGNORE INTO processed_sentences VALUES (?,?,?,?)', done_buf)
        con.commit()
        token_buf, chunk_buf, done_buf = [], [], []

    from datetime import datetime, timezone
    sids = [sid for sid, _t in todo]
    texts = (t for _s, t in todo)
    for i, doc in enumerate(nlp.pipe(texts, batch_size=batch_size, n_process=n_process)):
        sid = sids[i]
        for tok in doc:
            token_buf.append((_id(sid, tok.i), sid, tok.i, tok.text, tok.lemma_, tok.pos_, tok.tag_,
                               str(tok.morph) or None, tok.dep_, tok.head.i, tok.idx,
                               tok.idx + len(tok.text), int(tok.ent_type_ != ''), tok.ent_type_ or None,
                               int(tok.dep_ == 'ROOT')))
        for chunk in doc.noun_chunks:
            chunk_buf.append((_id(sid, chunk.start, chunk.end), sid, chunk.text, chunk.start_char,
                               chunk.end_char, chunk.root.i))
        done_buf.append((sid, len(doc), len(list(doc.sents)), datetime.now(timezone.utc).isoformat()))
        processed += 1
        if processed % 2000 == 0:
            flush()
        if processed % progress_every == 0:
            print(f'  진행: {processed}/{len(todo)} ({processed/(time.time()-start):.1f}문장/초)', flush=True)
    flush()
    report.update({'processed': processed, 'elapsed_seconds': round(time.time() - start, 1)})
    return report


if __name__ == '__main__':
    import argparse
    import sqlite3
    import spacy
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--batch-size', type=int, default=1000)
    parser.add_argument('--n-process', type=int, default=4)
    args = parser.parse_args()
    con = sqlite3.connect(args.db)
    nlp = spacy.load('en_core_web_sm')
    rep = build(con, nlp, batch_size=args.batch_size, n_process=args.n_process)
    con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
