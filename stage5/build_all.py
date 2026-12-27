"""Stage 5A orchestrator: builds the single stage5 database from scratch every run
(pending file -> atomic replace), so re-running never duplicates rows. Opens Stage 4's
integrated database strictly read-only (uri mode=ro) and never writes to it or to any
Stage 1/2/3 file.

Run: python build_all.py \
    --stage4 ../stage4/output/nativelex_integrated.sqlite \
    --wordnet-gz dictionary_sources/english-wordnet-2026.xml.gz \
    --out output
"""
import argparse
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import build_classification
import build_dictionary_layer

MIRROR_SCHEMA = """
CREATE TABLE stage4_headwords (id TEXT PRIMARY KEY, spelling TEXT UNIQUE NOT NULL, casefold_key TEXT NOT NULL);
CREATE TABLE stage4_inflection_candidates (
  form_headword_id TEXT NOT NULL, lemma_headword_id TEXT NOT NULL,
  form_kind TEXT NOT NULL, semantic_equivalence TEXT NOT NULL
);
CREATE TABLE stage4_frequency_summary (
  observation_id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, dataset TEXT NOT NULL,
  corpus_family TEXT NOT NULL, corpus_edition TEXT NOT NULL, representation TEXT NOT NULL,
  rank INTEGER, freq_per_million REAL, raw_count INTEGER
);
CREATE TABLE stage4_vocabulary_classification (
  headword_id TEXT PRIMARY KEY, category TEXT NOT NULL, confidence TEXT NOT NULL, basis TEXT NOT NULL
);
CREATE TABLE stage4_sources (source_key TEXT PRIMARY KEY, status TEXT NOT NULL, distribution_tier TEXT NOT NULL);
CREATE TABLE stage4_dataset_source_map (dataset_or_source TEXT PRIMARY KEY, source_key TEXT NOT NULL);
CREATE INDEX idx_stage4_inflection_form ON stage4_inflection_candidates(form_headword_id);
CREATE INDEX idx_stage4_freq_headword ON stage4_frequency_summary(headword_id);
CREATE INDEX idx_stage4_freq_edition ON stage4_frequency_summary(corpus_edition);

-- Dictionary-source license tracking (section 6): independent of Stage 4's fail-closed gate,
-- never auto-upgrades Stage 4 restricted datasets.
CREATE TABLE dictionary_sources (
  source_key TEXT PRIMARY KEY, version TEXT, url TEXT, license TEXT, license_url TEXT,
  attribution_text TEXT, file_sha256 TEXT, file_size_bytes INTEGER, downloaded_at_utc TEXT,
  distribution_tier TEXT NOT NULL CHECK (distribution_tier IN ('allowed_with_conditions','blocked_pending_review'))
);
CREATE VIEW distribution_eligible_dictionary_senses AS
  SELECT s.* FROM headword_dictionary_senses s
  JOIN dictionary_sources d ON d.source_key = s.dictionary_source
  WHERE d.distribution_tier = 'allowed_with_conditions';
"""


def copy_stage4_mirror(src, dst, report):
    cur = dst.cursor()
    headwords = src.execute('SELECT id, spelling, casefold_key FROM headwords').fetchall()
    cur.executemany('INSERT INTO stage4_headwords VALUES (?,?,?)', headwords)
    inflection = src.execute(
        'SELECT form_headword_id, lemma_headword_id, form_kind, semantic_equivalence '
        'FROM inflection_candidates').fetchall()
    cur.executemany('INSERT INTO stage4_inflection_candidates VALUES (?,?,?,?)', inflection)
    freq = src.execute(
        'SELECT observation_id, headword_id, dataset, corpus_family, corpus_edition, representation, '
        'rank, freq_per_million, raw_count FROM frequency_summary').fetchall()
    cur.executemany('INSERT INTO stage4_frequency_summary VALUES (?,?,?,?,?,?,?,?,?)', freq)
    vocab_class = src.execute(
        'SELECT headword_id, category, confidence, basis FROM vocabulary_classification').fetchall()
    cur.executemany('INSERT INTO stage4_vocabulary_classification VALUES (?,?,?,?)', vocab_class)
    sources = src.execute('SELECT source_key, status, distribution_tier FROM sources').fetchall()
    cur.executemany('INSERT INTO stage4_sources VALUES (?,?,?)', sources)
    dataset_map = src.execute('SELECT dataset_or_source, source_key FROM dataset_source_map').fetchall()
    cur.executemany('INSERT INTO stage4_dataset_source_map VALUES (?,?)', dataset_map)
    dst.commit()
    report['stage4_mirror'] = {
        'headwords': len(headwords), 'inflection_candidates': len(inflection),
        'frequency_summary': len(freq), 'vocabulary_classification': len(vocab_class),
        'sources': len(sources), 'dataset_source_map': len(dataset_map),
    }


def load_dictionary_sources(dst, manifest_path, report):
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    # Section 6: a cleared dictionary license never auto-clears Stage 4's own restricted
    # sources (SUBTLEX-US, PHaVE/PHRASE, State Dept materials stay exactly as Stage 4 set them).
    dst.execute('INSERT INTO dictionary_sources VALUES (?,?,?,?,?,?,?,?,?,?)', (
        'Open English Wordnet 2026', manifest['version'], manifest['download_url'],
        manifest['license'], manifest['license_url'], manifest['attribution_text'],
        manifest['sha256'], manifest['file_size_bytes'], manifest['downloaded_at_utc'],
        'allowed_with_conditions'))
    dst.commit()
    report['dictionary_sources'] = {'Open English Wordnet 2026': 'allowed_with_conditions (CC-BY 4.0)'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage4', type=Path, default=Path('../stage4/output/nativelex_integrated.sqlite'))
    parser.add_argument('--wordnet-gz', type=Path, default=Path('dictionary_sources/english-wordnet-2026.xml.gz'))
    parser.add_argument('--manifest', type=Path, default=Path('dictionary_sources/source_manifest.json'))
    parser.add_argument('--out', type=Path, default=Path('output'))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    final_path = args.out / 'nativelex_dictionary.sqlite'
    pending_path = args.out / 'nativelex_dictionary.pending.sqlite'
    pending_path.unlink(missing_ok=True)

    src = sqlite3.connect(f'file:{args.stage4.resolve()}?mode=ro', uri=True)
    dst = sqlite3.connect(pending_path)
    dst.executescript(MIRROR_SCHEMA)

    report = {'built_at': datetime.now(timezone.utc).isoformat()}
    copy_stage4_mirror(src, dst, report)
    load_dictionary_sources(dst, args.manifest, report)
    build_dictionary_layer.build(dst, args.wordnet_gz, report)
    build_classification.build(dst, report)

    assert dst.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    dst.commit()
    dst.close()
    src.close()
    pending_path.replace(final_path)
    (args.out / 'build_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
