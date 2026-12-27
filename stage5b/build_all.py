"""Stage 5B orchestrator. Opens Stage 4's and Stage 5A's databases strictly read-only
(uri mode=ro) and never writes to them or to any Stage 1-5A file. Rebuilds the entire Stage 5B
database from scratch every run (pending file -> atomic replace), so re-running never
duplicates rows.

Run: python build_all.py --stage4 ../stage4/output/nativelex_integrated.sqlite \
    --stage5a ../stage5/output/nativelex_dictionary.sqlite --out output
"""
import argparse
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import build_classification_v2
import build_cmudict_layer
import build_corrections
import build_kaikki_layer
import build_namenet_layer
import build_policy_thresholds
import build_priority_score

MIRROR_SCHEMA = """
CREATE TABLE stage4_headwords (id TEXT PRIMARY KEY, spelling TEXT UNIQUE NOT NULL, casefold_key TEXT NOT NULL);
CREATE TABLE stage4_frequency_summary (
  observation_id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, dataset TEXT NOT NULL,
  corpus_family TEXT NOT NULL, corpus_edition TEXT NOT NULL, representation TEXT NOT NULL,
  rank INTEGER, freq_per_million REAL, raw_count INTEGER
);
CREATE INDEX idx_stage4_freq_headword ON stage4_frequency_summary(headword_id);
CREATE INDEX idx_stage4_freq_edition ON stage4_frequency_summary(corpus_edition);
CREATE TABLE stage4_sources (source_key TEXT PRIMARY KEY, status TEXT NOT NULL, distribution_tier TEXT NOT NULL);

CREATE TABLE wn_lexical_entries (id TEXT PRIMARY KEY, lemma TEXT NOT NULL, pos_raw TEXT NOT NULL);
CREATE TABLE wn_senses (id TEXT PRIMARY KEY, lexical_entry_id TEXT NOT NULL, synset_id TEXT NOT NULL);
CREATE TABLE wn_synsets (id TEXT PRIMARY KEY, pos_raw TEXT NOT NULL, definition TEXT);
CREATE TABLE wn_synset_examples (synset_id TEXT NOT NULL, example_text TEXT NOT NULL);
CREATE TABLE wn_synset_relations (synset_id TEXT NOT NULL, rel_type TEXT NOT NULL, target_synset_id TEXT NOT NULL);
CREATE INDEX idx_wn_senses_entry ON wn_senses(lexical_entry_id);

CREATE TABLE dictionary_sources (
  source_key TEXT PRIMARY KEY, version TEXT, url TEXT, license TEXT, license_url TEXT,
  attribution_text TEXT, file_sha256 TEXT, file_size_bytes INTEGER, downloaded_at_utc TEXT,
  distribution_tier TEXT NOT NULL CHECK (distribution_tier IN ('allowed_with_conditions','blocked_pending_review'))
);
"""


def copy_stage4_mirror(src, dst, report):
    cur = dst.cursor()
    headwords = src.execute('SELECT id, spelling, casefold_key FROM headwords').fetchall()
    cur.executemany('INSERT INTO stage4_headwords VALUES (?,?,?)', headwords)
    freq = src.execute(
        'SELECT observation_id, headword_id, dataset, corpus_family, corpus_edition, representation, '
        'rank, freq_per_million, raw_count FROM frequency_summary').fetchall()
    cur.executemany('INSERT INTO stage4_frequency_summary VALUES (?,?,?,?,?,?,?,?,?)', freq)
    sources = src.execute('SELECT source_key, status, distribution_tier FROM sources').fetchall()
    cur.executemany('INSERT INTO stage4_sources VALUES (?,?,?)', sources)
    dst.commit()
    report['stage4_mirror'] = {'headwords': len(headwords), 'frequency_summary': len(freq), 'sources': len(sources)}


def copy_stage5a_wn_mirror(src, dst, report):
    cur = dst.cursor()
    entries = src.execute('SELECT id, lemma, pos_raw FROM wn_lexical_entries').fetchall()
    cur.executemany('INSERT INTO wn_lexical_entries VALUES (?,?,?)', entries)
    senses = src.execute('SELECT id, lexical_entry_id, synset_id FROM wn_senses').fetchall()
    cur.executemany('INSERT INTO wn_senses VALUES (?,?,?)', senses)
    synsets = src.execute('SELECT id, pos_raw, definition FROM wn_synsets').fetchall()
    cur.executemany('INSERT INTO wn_synsets VALUES (?,?,?)', synsets)
    examples = src.execute('SELECT synset_id, example_text FROM wn_synset_examples').fetchall()
    cur.executemany('INSERT INTO wn_synset_examples VALUES (?,?)', examples)
    relations = src.execute('SELECT synset_id, rel_type, target_synset_id FROM wn_synset_relations').fetchall()
    cur.executemany('INSERT INTO wn_synset_relations VALUES (?,?,?)', relations)
    dst.commit()
    report['stage5a_wn_mirror'] = {'entries': len(entries), 'senses': len(senses), 'synsets': len(synsets)}


def load_dictionary_sources(dst, manifests, report):
    cur = dst.cursor()
    rows = [
        ('kaikki.org Wiktionary extract (English)', None, manifests['kaikki']['download_url'],
         manifests['kaikki']['content_license'], manifests['kaikki']['license_source_url'],
         manifests['kaikki']['attribution_note'], manifests['kaikki']['sha256'],
         manifests['kaikki']['file_size_bytes'], manifests['kaikki']['downloaded_at_utc'],
         'allowed_with_conditions'),
        ('Open English Wordnet 2026-plus (Namenet increment)', manifests['namenet']['version'],
         manifests['namenet']['download_url'], manifests['namenet']['license'],
         manifests['namenet']['license_url'], manifests['namenet']['attribution_text'],
         manifests['namenet']['sha256'], manifests['namenet']['file_size_bytes'],
         manifests['namenet']['downloaded_at_utc'], 'allowed_with_conditions'),
        ('CMUdict', None, manifests['cmudict']['download_url'], manifests['cmudict']['license'],
         manifests['cmudict']['license_url'], manifests['cmudict']['license'],
         manifests['cmudict']['sha256'], manifests['cmudict']['file_size_bytes'],
         manifests['cmudict']['downloaded_at_utc'], 'allowed_with_conditions'),
    ]
    cur.executemany('INSERT INTO dictionary_sources VALUES (?,?,?,?,?,?,?,?,?,?)', rows)
    dst.commit()
    report['dictionary_sources'] = {r[0]: r[9] for r in rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage4', type=Path, default=Path('../stage4/output/nativelex_integrated.sqlite'))
    parser.add_argument('--stage5a', type=Path, default=Path('../stage5/output/nativelex_dictionary.sqlite'))
    parser.add_argument('--kaikki-gz', type=Path,
                         default=Path('dictionary_sources/kaikki.org-dictionary-English.jsonl.gz'))
    parser.add_argument('--namenet-gz', type=Path,
                         default=Path('dictionary_sources/english-wordnet-2026-plus.xml.gz'))
    parser.add_argument('--cmudict', type=Path, default=Path('dictionary_sources/cmudict.dict'))
    parser.add_argument('--out', type=Path, default=Path('output'))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    final_path = args.out / 'nativelex_stage5b.sqlite'
    pending_path = args.out / 'nativelex_stage5b.pending.sqlite'
    pending_path.unlink(missing_ok=True)

    stage4 = sqlite3.connect(f'file:{args.stage4.resolve()}?mode=ro', uri=True)
    stage5a = sqlite3.connect(f'file:{args.stage5a.resolve()}?mode=ro', uri=True)
    dst = sqlite3.connect(pending_path)
    dst.executescript(MIRROR_SCHEMA)

    report = {'built_at': datetime.now(timezone.utc).isoformat()}
    copy_stage4_mirror(stage4, dst, report)
    copy_stage5a_wn_mirror(stage5a, dst, report)

    manifests = {
        'kaikki': json.loads(Path('dictionary_sources/kaikki_source_manifest.json').read_text()),
        'namenet': json.loads(Path('dictionary_sources/namenet_source_manifest.json').read_text()),
        'cmudict': json.loads(Path('dictionary_sources/cmudict_source_manifest.json').read_text()),
    }
    load_dictionary_sources(dst, manifests, report)

    build_kaikki_layer.build(dst, args.kaikki_gz, report)
    build_namenet_layer.build(dst, args.namenet_gz, report)
    build_cmudict_layer.build(dst, args.cmudict, report)
    build_corrections.build(dst, args.stage4, args.stage5a, report)
    build_classification_v2.build(dst, report)
    build_policy_thresholds.build(dst, report)
    build_priority_score.build(dst, report)

    assert dst.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    dst.commit()
    dst.close()
    stage4.close()
    stage5a.close()
    pending_path.replace(final_path)
    (args.out / 'build_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
