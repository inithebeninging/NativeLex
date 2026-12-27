"""Stage 6 section 4: raw sentence/document/source ingestion into corpus.sqlite. No quality
filtering happens here (that is section 6, applied after spaCy tokenization) -- this step only
records original text, provenance, and a reproducible sampling order so the 'smoke test' 10,000
is a strict prefix of the 'initial corpus' 100,000 (same seeded order), making the two directly
comparable rather than two unrelated samples.

Sources ingested now (see corpus_sources/source_evaluation.json for why the other 4 of 7
candidate sources are deferred):
- Tatoeba English sentences (new download, CC BY 2.0 FR / CC0 1.0)
- Stage5B kaikki(Wiktionary) example sentences (no new download, CC BY-SA 4.0 + GFDL)
- Stage1 US State Dept dialogue_turns (no new download, unresolved_by_component -> local-only)
"""
import bz2
import hashlib
import json
import random
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS corpus_sources (
  source_id TEXT PRIMARY KEY, source_name TEXT NOT NULL, source_url TEXT,
  dataset_version TEXT, license TEXT NOT NULL,
  distribution_status TEXT NOT NULL CHECK (distribution_status IN
    ('allowed_with_conditions','blocked_pending_review')),
  attribution TEXT NOT NULL, retrieved_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES corpus_sources(source_id),
  original_title TEXT, author TEXT, publication_date TEXT, genre TEXT, register TEXT,
  dialect TEXT, document_locator TEXT NOT NULL, original_text_ref TEXT
);
CREATE TABLE IF NOT EXISTS sentences (
  sentence_id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(document_id),
  original_text TEXT NOT NULL, normalized_text TEXT,
  original_offset_start INTEGER, original_offset_end INTEGER, sentence_order INTEGER NOT NULL,
  token_count INTEGER, quality_flags TEXT, content_hash TEXT NOT NULL,
  sample_rank INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sentence_source_locations (
  id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, sentence_id TEXT NOT NULL,
  document_id TEXT NOT NULL, source_id TEXT NOT NULL, original_offset_start INTEGER,
  original_offset_end INTEGER, sentence_order INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sentences_document ON sentences(document_id);
CREATE INDEX IF NOT EXISTS idx_sentences_hash ON sentences(content_hash);
CREATE INDEX IF NOT EXISTS idx_sentences_rank ON sentences(sample_rank);
CREATE INDEX IF NOT EXISTS idx_ssl_hash ON sentence_source_locations(content_hash);
"""

HERE = Path(__file__).resolve().parent.parent


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _norm(text):
    return ' '.join(text.strip().split())


def register_sources(con):
    now = datetime.now(timezone.utc).isoformat()
    rows = [
        ('tatoeba', 'Tatoeba English sentences',
         'https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2',
         'retrieved 2026-12-15 weekly export', 'CC BY 2.0 FR (part CC0 1.0)',
         'allowed_with_conditions',
         'Tatoeba sentences are attributed to individual contributing users per Tatoeba terms; '
         'bulk attribution: Tatoeba.org contributors, https://tatoeba.org', now),
        ('stage5b_kaikki', 'kaikki.org Wiktionary extract example sentences',
         '(reused from stage5b/output/nativelex_stage5b.sqlite, no new download)',
         'stage5b build', 'CC BY-SA 4.0 + GFDL', 'allowed_with_conditions',
         'English Wiktionary contributors via kaikki.org extraction', now),
        ('state_dept_dialogues', 'US State Dept educational dialogue turns',
         '(reused from data_engine/output/dialogue_turns.jsonl, no new download)',
         'data_engine stage3 extraction', 'unresolved_by_component', 'blocked_pending_review',
         'US Department of State / americanenglish.org educational materials '
         '(rights unresolved per Stage4 fail-closed policy -- local research use only)', now),
    ]
    con.executemany('INSERT OR IGNORE INTO corpus_sources VALUES (?,?,?,?,?,?,?,?)', rows)
    con.commit()


def ingest_tatoeba(con, tsv_bz2_path, target_count, seed=20261215):
    doc_id = _id('tatoeba', 'all')
    con.execute('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?)', (
        doc_id, 'tatoeba', 'Tatoeba English sentence collection', None, None,
        'mixed_short_sentences', 'conversational_written', 'en-US/mixed',
        'eng_sentences_detailed.tsv.bz2', 'entire file (no single original document)'))
    con.commit()

    with bz2.open(tsv_bz2_path, 'rt', encoding='utf-8') as f:
        lines = [line for line in f]
    rng = random.Random(seed)
    indices = list(range(len(lines)))
    rng.shuffle(indices)
    sampled = indices[:target_count]

    rows, loc_rows, seen_hash = [], [], {}
    for rank, idx in enumerate(sampled):
        parts = lines[idx].rstrip('\n').split('\t')
        if len(parts) < 3 or parts[1] != 'eng':
            continue
        text = parts[2]
        if not text.strip():
            continue
        content_hash = hashlib.sha256(_norm(text).casefold().encode()).hexdigest()[:24]
        sid = _id('tatoeba', parts[0])
        if content_hash in seen_hash:
            loc_rows.append((_id('loc', sid), content_hash, seen_hash[content_hash], doc_id,
                              'tatoeba', None, None, rank))
            continue
        seen_hash[content_hash] = sid
        rows.append((sid, doc_id, text, None, None, None, rank, None, None, content_hash, rank))
    con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.executemany('INSERT OR IGNORE INTO sentence_source_locations VALUES (?,?,?,?,?,?,?,?)', loc_rows)
    con.commit()
    return {'requested': target_count, 'inserted_unique_sentences': len(rows),
            'duplicate_locations_recorded': len(loc_rows)}


def ingest_kaikki_examples(con, stage5b_db_path):
    con.execute(f"ATTACH DATABASE 'file:{Path(stage5b_db_path).resolve()}?mode=ro' AS s5b")
    doc_id = _id('stage5b_kaikki', 'all')
    con.execute('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?)', (
        doc_id, 'stage5b_kaikki', 'kaikki.org Wiktionary example sentences', None, None,
        'dictionary_example', 'mixed', 'en-mixed', 'headword_dictionary_senses_v2+kaikki_senses',
        'per-sense examples_json'))
    con.commit()
    rows, seen_hash, rank = [], {}, 0
    for (examples_json,) in con.execute(
            "SELECT examples_json FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0 AND examples_json != '[]'"):
        for text in json.loads(examples_json):
            text = _norm(text)
            if not text or len(text) < 3:
                continue
            content_hash = hashlib.sha256(text.casefold().encode()).hexdigest()[:24]
            if content_hash in seen_hash:
                continue
            seen_hash[content_hash] = True
            sid = _id('kaikki_wn', content_hash)
            rows.append((sid, doc_id, text, None, None, None, rank, None, None, content_hash, -1))
            rank += 1
    con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.commit()
    con.execute('DETACH DATABASE s5b')
    return {'inserted_unique_sentences': len(rows)}


def ingest_state_dept(con, jsonl_path):
    # One document per dialogue_id (not one giant document) so sentence_order gives a real,
    # usable preceding/following-turn context lookup within that dialogue.
    recs = [json.loads(line) for line in open(jsonl_path, encoding='utf-8')]
    by_dialogue = {}
    for rec in recs:
        by_dialogue.setdefault((rec['locator']['file'], rec['dialogue_id']), []).append(rec)

    doc_rows = []
    for (source_file, dialogue_id), turns in by_dialogue.items():
        doc_id = _id('state_dept_dialogues', source_file, dialogue_id)
        topic = turns[0].get('topic')
        doc_rows.append((doc_id, 'state_dept_dialogues', topic, None, None, 'dialogue',
                          'conversational_spoken_style', 'en-US',
                          f'{source_file}#dialogue_{dialogue_id}', 'data_engine/output/dialogue_turns.jsonl'))
    con.executemany('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?)', doc_rows)
    con.commit()

    rows, seen_hash, global_rank = [], {}, 0
    for (source_file, dialogue_id), turns in by_dialogue.items():
        doc_id = _id('state_dept_dialogues', source_file, dialogue_id)
        for order, rec in enumerate(turns):
            text = _norm(rec['text'])
            if not text:
                continue
            content_hash = hashlib.sha256(text.casefold().encode()).hexdigest()[:24]
            if content_hash in seen_hash:
                continue
            seen_hash[content_hash] = True
            rows.append((rec['id'], doc_id, text, None, None, None, order, None, None,
                         content_hash, -1))
            global_rank += 1
    con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.commit()
    return {'inserted_unique_sentences': len(rows), 'documents': len(doc_rows)}


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=HERE / 'output' / 'corpus.sqlite')
    parser.add_argument('--tatoeba-tsv-bz2', type=Path,
                         default=HERE / 'corpus_sources' / 'eng_sentences_detailed.tsv.bz2')
    parser.add_argument('--stage5b-db', type=Path,
                         default=HERE.parent / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite')
    parser.add_argument('--state-dept-jsonl', type=Path,
                         default=HERE.parent / 'data_engine' / 'output' / 'dialogue_turns.jsonl')
    parser.add_argument('--tatoeba-target', type=int, default=100000)
    args = parser.parse_args()
    args.db.parent.mkdir(parents=True, exist_ok=True)

    con = sqlite3.connect(args.db, uri=True)
    con.executescript(SCHEMA)
    register_sources(con)
    report = {
        'tatoeba': ingest_tatoeba(con, args.tatoeba_tsv_bz2, args.tatoeba_target),
        'kaikki_examples': ingest_kaikki_examples(con, args.stage5b_db),
        'state_dept': ingest_state_dept(con, args.state_dept_jsonl),
    }
    con.close()
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
