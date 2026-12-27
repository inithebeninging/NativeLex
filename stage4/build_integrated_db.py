"""Stage 4: build an integrated, read-only-sourced SQLite database from Stage 2 (lexical
staging) and Stage 3 (expression/triage) outputs, without modifying any upstream file.

Run: python build_integrated_db.py --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite \
    --stage3 ../data_engine/output --source-rights ../data_engine/source_rights.json --out output

Design rules (see stage4/README.md for full rationale):
- Stage 1/2/3 files are opened read-only and never written to.
- Layer 1 tables are a verbatim copy of Stage 2 tables; primary keys are preserved unchanged
  so Stage 2 <-> Stage 4 ids stay joinable without translation.
- Layer 2 (frequency_summary, inflection_candidates) is derived and regenerable from Layer 1 /
  Stage 3 jsonl; it never invents a number that is not present in a source payload, and absence
  of a row means "no data", not zero.
- Layer 3 holds Stage 3 expression/discourse extraction under its own id namespace.
- Layer 4 (sources, dataset_source_map) tracks per-source license status and exposes a
  fail-closed "distribution_eligible_*" view: unmapped or unresolved sources are excluded
  by default, never included by default.
- vocabulary_classification only assigns a category when an existing-data rule justifies it;
  everything else stays '판정 불확실' rather than guessing.
- The whole database is rebuilt from scratch into a .pending file and atomically replaced, so
  rerunning this script never duplicates rows.
"""
import argparse
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
PRAGMA foreign_keys=ON;

-- ===== Layer 1: verbatim from Stage 2 (ids unchanged) =====
CREATE TABLE headwords (
  id TEXT PRIMARY KEY, spelling TEXT UNIQUE NOT NULL, casefold_key TEXT NOT NULL
);
CREATE TABLE lexical_units (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL REFERENCES headwords(id),
  pos_raw TEXT NOT NULL, representation TEXT NOT NULL,
  sense_status TEXT NOT NULL DEFAULT 'unresolved'
);
CREATE TABLE observations (
  id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES lexical_units(id),
  dataset TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE provenance (
  observation_id TEXT NOT NULL REFERENCES observations(id), file TEXT NOT NULL, locator TEXT NOT NULL
);
CREATE TABLE form_links (
  id TEXT PRIMARY KEY, form_headword_id TEXT NOT NULL REFERENCES headwords(id),
  lemma_headword_id TEXT NOT NULL REFERENCES headwords(id), pos_raw TEXT NOT NULL,
  evidence_json TEXT NOT NULL
);
CREATE TABLE definition_candidates (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL REFERENCES headwords(id),
  definition TEXT NOT NULL, source TEXT NOT NULL, locator TEXT NOT NULL,
  sense_status TEXT NOT NULL DEFAULT 'unresolved'
);
CREATE TABLE document_pages (
  file TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(file, page)
);
CREATE INDEX idx_lexical_units_headword ON lexical_units(headword_id);
CREATE INDEX idx_observations_unit ON observations(unit_id);
CREATE INDEX idx_provenance_observation ON provenance(observation_id);
CREATE INDEX idx_form_links_form ON form_links(form_headword_id);
CREATE INDEX idx_form_links_lemma ON form_links(lemma_headword_id);
CREATE INDEX idx_definition_candidates_headword ON definition_candidates(headword_id);

-- ===== Layer 2: derived / regenerable (never a source of truth by itself) =====
CREATE TABLE frequency_summary (
  observation_id TEXT PRIMARY KEY REFERENCES observations(id),
  headword_id TEXT NOT NULL REFERENCES headwords(id),
  dataset TEXT NOT NULL,
  corpus_family TEXT NOT NULL,       -- SUBTLEX | COCA | NGSL
  corpus_edition TEXT NOT NULL,      -- COCA-top5000 | COCA-sample | NGSL-1.2 | NGSL-Spoken-1.2 | NGSL-31k-research
  representation TEXT NOT NULL,      -- lemma | surface
  rank INTEGER,
  freq_per_million REAL,
  raw_count INTEGER,
  extra_json TEXT
);
CREATE INDEX idx_freq_headword ON frequency_summary(headword_id);
CREATE INDEX idx_freq_edition ON frequency_summary(corpus_edition);

CREATE TABLE inflection_candidates (
  form_headword_id TEXT NOT NULL REFERENCES headwords(id),
  lemma_headword_id TEXT NOT NULL REFERENCES headwords(id),
  form_kind TEXT NOT NULL,           -- regular_suffix_candidate | other_inflection_candidate
  semantic_equivalence TEXT NOT NULL DEFAULT 'pending_sense_check',
  evidence_json TEXT,
  PRIMARY KEY (form_headword_id, lemma_headword_id)
);

-- ===== Layer 3: Stage 3 expression / discourse extraction (own id namespace) =====
CREATE TABLE expressions (
  id TEXT PRIMARY KEY, category TEXT NOT NULL, expression TEXT NOT NULL,
  source TEXT NOT NULL, locator_json TEXT NOT NULL, status TEXT NOT NULL, extra_json TEXT
);
CREATE TABLE expression_senses (
  id TEXT PRIMARY KEY, expression_id TEXT NOT NULL REFERENCES expressions(id),
  sense_number INTEGER, definition_en TEXT, example_text TEXT, source_percentage REAL,
  status TEXT NOT NULL
);
CREATE TABLE dialogue_turns (
  id TEXT PRIMARY KEY, text TEXT NOT NULL, speaker TEXT, dialogue_id TEXT, topic TEXT,
  source_file TEXT, source_page INTEGER, status TEXT NOT NULL, extra_json TEXT
);
CREATE TABLE expression_headword_links (   -- intentionally empty bridge for future manual/automatic linking
  expression_id TEXT NOT NULL REFERENCES expressions(id),
  headword_id TEXT NOT NULL REFERENCES headwords(id),
  confidence TEXT, method TEXT,
  PRIMARY KEY(expression_id, headword_id)
);
CREATE INDEX idx_expression_senses_expression ON expression_senses(expression_id);

-- ===== Layer 4: sources / licensing (fail-closed distribution gate) =====
CREATE TABLE sources (
  source_key TEXT PRIMARY KEY, url TEXT, checked_date TEXT,
  status TEXT NOT NULL,              -- verbatim from source_rights.json (or 'unresolved' if absent there)
  license TEXT, note TEXT,
  distribution_tier TEXT NOT NULL CHECK (distribution_tier IN
    ('allowed_with_conditions','blocked_pending_review'))
);
CREATE TABLE dataset_source_map (
  dataset_or_source TEXT PRIMARY KEY,   -- matches observations.dataset, expressions.source,
                                         -- provenance.file, document_pages.file, or dialogue_turns.source_file
  source_key TEXT NOT NULL REFERENCES sources(source_key)
);

CREATE VIEW casefold_siblings AS
  SELECT casefold_key, GROUP_CONCAT(spelling, ' | ') AS spellings, COUNT(*) AS variant_count
  FROM headwords GROUP BY casefold_key HAVING COUNT(*) > 1;

CREATE VIEW distribution_eligible_observations AS
  SELECT o.* FROM observations o
  JOIN dataset_source_map m ON m.dataset_or_source = o.dataset
  JOIN sources s ON s.source_key = m.source_key
  WHERE s.distribution_tier = 'allowed_with_conditions';

CREATE VIEW distribution_eligible_expressions AS
  SELECT e.* FROM expressions e
  JOIN dataset_source_map m ON m.dataset_or_source = e.source
  JOIN sources s ON s.source_key = m.source_key
  WHERE s.distribution_tier = 'allowed_with_conditions';

CREATE VIEW distribution_eligible_dialogue_turns AS
  SELECT d.* FROM dialogue_turns d
  JOIN dataset_source_map m ON m.dataset_or_source = d.source_file
  JOIN sources s ON s.source_key = m.source_key
  WHERE s.distribution_tier = 'allowed_with_conditions';

-- ===== Filtering preparation (section 4): structure + evidence, no guessing =====
CREATE TABLE vocabulary_classification (
  headword_id TEXT PRIMARY KEY REFERENCES headwords(id),
  category TEXT NOT NULL CHECK (category IN (
    '일반 학습 어휘','초고빈도 기초 어휘','기초 어휘의 확장 의미','인명','지명','브랜드','기관명',
    '약어','실용적인 약어','오탈자 및 노이즈','활용형','희귀 어휘','고어','전문 어휘','판정 불확실'
  )),
  confidence TEXT NOT NULL CHECK (confidence IN ('rule_based','uncertain')),
  basis TEXT NOT NULL,
  evidence_json TEXT,
  rule_version TEXT NOT NULL,
  assigned_at TEXT NOT NULL
);
"""

RULE_VERSION = 'stage4-v1-evidence-only'

# dataset / provenance-file / document_pages-file / expression-source / dialogue source_file
# literal strings observed in Stage 2 + Stage 3 outputs, mapped to a canonical source_key.
# 'NGSL-31k-research (unlisted)' is added deliberately: source_rights.json has no explicit
# entry for this specific NGSL sub-list, so it is tracked separately rather than silently
# folded into 'NGSL 1.2' (which would overstate how settled its rights are).
DATASET_SOURCE_MAP = {
    'SUBTLEX-US': 'SUBTLEX-US',
    'raw/subtlex_00.zip': 'SUBTLEX-US',
    'COCA-top5000-lemmas': 'COCA free top lists',
    'COCA-top5000-subgenres': 'COCA free top lists',
    'COCA-top5000-form-links': 'COCA free top lists',
    'COCA-top5000-surfaces': 'COCA free top lists',
    'COCA-sample-lemmas': 'COCA free top lists',
    'COCA-sample-subgenres': 'COCA free top lists',
    'COCA-sample-form-links': 'COCA free top lists',
    'COCA-sample-surfaces': 'COCA free top lists',
    'raw/coca_02.xlsx': 'COCA free top lists',
    'raw/coca_03.xlsx': 'COCA free top lists',
    'raw/coca_06.xlsx': 'COCA free top lists',
    'raw/coca_08.xlsx': 'COCA free top lists',
    'raw/coca_10.xlsx': 'COCA free top lists',
    'raw/coca_00.pdf': 'COCA free top lists',
    'NGSL-1.2-stats': 'NGSL 1.2',
    'raw/ngsl_00.csv': 'NGSL 1.2',
    'raw/ngsl_04.xlsx': 'NGSL 1.2',
    'NGSL-Spoken-1.2-stats': 'NGSL-Spoken 1.2',
    'raw/ngsl_spoken_03.csv': 'NGSL-Spoken 1.2',
    'raw/ngsl_spoken_04.csv': 'NGSL-Spoken 1.2',
    'NGSL-31k-research': 'NGSL-31k-research (unlisted)',
    'raw/ngsl_05.xlsx': 'NGSL-31k-research (unlisted)',
    'PHRASE List; BNC': 'PHaVE / PHRASE',
    'PHaVE; COCA': 'PHaVE / PHRASE',
    'raw/schmitt_00.pdf': 'PHaVE / PHRASE',
    'In the Loop': 'US Department of State educational books',
    'raw/state_loop_full.pdf': 'US Department of State educational books',
    'raw/state_dialogs_full.pdf': 'US Department of State educational books',
    'raw/state_more_full.pdf': 'US Department of State educational books',
    'raw/state_everyday_full.pdf': 'US Department of State educational books',
    'state_loop_full.pdf': 'US Department of State educational books',
    'state_dialogs_full.pdf': 'US Department of State educational books',
    'state_more_full.pdf': 'US Department of State educational books',
    'state_everyday_full.pdf': 'US Department of State educational books',
}

# status (verbatim from source_rights.json) -> distribution_tier.
# This is a fixed, documented 2-bucket mapping of the EXISTING status values; it does not
# change any status/license/note text from source_rights.json.
STATUS_TO_TIER = {
    'explicit_license': 'allowed_with_conditions',
    'source_condition_observed': 'allowed_with_conditions',
    'unresolved': 'blocked_pending_review',
    'unresolved_by_component': 'blocked_pending_review',
}


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def to_float(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(',', '')
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def to_int(value):
    f = to_float(value)
    return int(f) if f is not None else None


def load_jsonl(path):
    if not path.exists():
        return []
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream if line.strip()]


def copy_layer1(src, dst, report):
    """Verbatim copy of Stage 2 tables with renamed FK columns only (ids unchanged)."""
    cur = dst.cursor()

    headwords = src.execute('SELECT id, spelling, casefold_key FROM spelling_groups').fetchall()
    cur.executemany('INSERT INTO headwords VALUES (?,?,?)', headwords)
    report['layer1']['headwords'] = len(headwords)

    units = src.execute(
        'SELECT id, group_id, pos_raw, representation, sense_status FROM lexical_units').fetchall()
    cur.executemany('INSERT INTO lexical_units VALUES (?,?,?,?,?)', units)
    report['layer1']['lexical_units'] = len(units)

    observations = src.execute('SELECT id, unit_id, dataset, payload_json FROM observations').fetchall()
    cur.executemany('INSERT INTO observations VALUES (?,?,?,?)', observations)
    report['layer1']['observations'] = len(observations)

    provenance = src.execute('SELECT observation_id, file, locator FROM provenance').fetchall()
    cur.executemany('INSERT INTO provenance VALUES (?,?,?)', provenance)
    report['layer1']['provenance'] = len(provenance)

    form_links = src.execute(
        'SELECT id, form_group, lemma_group, pos_raw, evidence_json FROM form_links').fetchall()
    cur.executemany('INSERT INTO form_links VALUES (?,?,?,?,?)', form_links)
    report['layer1']['form_links'] = len(form_links)

    definitions = src.execute(
        'SELECT id, group_id, definition, source, locator, sense_status FROM definition_candidates'
    ).fetchall()
    cur.executemany('INSERT INTO definition_candidates VALUES (?,?,?,?,?,?)', definitions)
    report['layer1']['definition_candidates'] = len(definitions)

    pages = src.execute('SELECT file, page, text FROM document_pages').fetchall()
    cur.executemany('INSERT INTO document_pages VALUES (?,?,?)', pages)
    report['layer1']['document_pages'] = len(pages)
    dst.commit()


def extract_frequency(dataset, payload):
    """Return a normalized (corpus_family, corpus_edition, representation, rank,
    freq_per_million, raw_count, extra) tuple for one observation payload, or None if the
    dataset is not a direct frequency/rank source (e.g. subgenre breakdowns, form-link rows)."""
    if dataset == 'SUBTLEX-US':
        return ('SUBTLEX', 'SUBTLEX-US', 'surface', None,
                to_float(payload.get('SUBTLWF')), to_int(payload.get('FREQcount')),
                {'CDcount': payload.get('CDcount'), 'SUBTLCD': payload.get('SUBTLCD')})
    if dataset == 'COCA-top5000-lemmas':
        return ('COCA', 'COCA-top5000', 'lemma', to_int(payload.get('rank')),
                to_float(payload.get('perMil')), to_int(payload.get('freq')),
                {'PoS': payload.get('PoS'), 'range': payload.get('range')})
    if dataset == 'COCA-top5000-surfaces':
        return ('COCA', 'COCA-top5000', 'surface', to_int(payload.get('rank')),
                None, to_int(payload.get('freq')), {'#texts': payload.get('#texts')})
    if dataset == 'COCA-sample-lemmas':
        return ('COCA', 'COCA-sample', 'lemma', to_int(payload.get('rank')),
                to_float(payload.get('perMil')), to_int(payload.get('freq')),
                {'PoS': payload.get('PoS'), 'range': payload.get('range'),
                 'sampling_note': 'every_10th_rank_official_free_sample'})
    if dataset == 'COCA-sample-surfaces':
        return ('COCA', 'COCA-sample', 'surface', to_int(payload.get('rank')),
                None, to_int(payload.get('freq')),
                {'#texts': payload.get('#texts'), 'sampling_note': 'every_10th_rank_official_free_sample'})
    if dataset == 'NGSL-1.2-stats':
        return ('NGSL', 'NGSL-1.2', 'lemma', to_int(payload.get('SFI Rank')),
                to_float(payload.get('Adjusted Frequency per Million (U)')), None,
                {'SFI': payload.get('SFI')})
    if dataset == 'NGSL-Spoken-1.2-stats':
        return ('NGSL', 'NGSL-Spoken-1.2', 'lemma', to_int(payload.get('Rank')),
                to_float(payload.get('U')), None, {'SFI': payload.get('SFI')})
    if dataset == 'NGSL-31k-research':
        return ('NGSL', 'NGSL-31k-research', 'lemma', to_int(payload.get('RawFreq_Rank')),
                to_float(payload.get('U')), to_int(payload.get('F')),
                {'Wordlist': payload.get('Wordlist'), 'SFI': payload.get('SFI'),
                 'WL_SFI_Rank': payload.get('WL_SFI_Rank'), 'D': payload.get('D'),
                 'Coverage': payload.get('Coverage')})
    # COCA-*-subgenres (per-genre raw counts, not a single rank/freq) and COCA-*-form-links
    # (already captured in the form_links table) are intentionally not summarized here.
    return None


def build_frequency_summary(dst, report):
    cur = dst.cursor()
    rows = dst.execute("""
        SELECT o.id, u.headword_id, o.dataset, o.payload_json
        FROM observations o JOIN lexical_units u ON u.id = o.unit_id
    """).fetchall()
    inserted, skipped_by_dataset, parse_failures = 0, {}, 0
    for obs_id, headword_id, dataset, payload_json in rows:
        payload = json.loads(payload_json)
        extracted = extract_frequency(dataset, payload)
        if extracted is None:
            skipped_by_dataset[dataset] = skipped_by_dataset.get(dataset, 0) + 1
            continue
        family, edition, representation, rank, freq, raw_count, extra = extracted
        if rank is None and freq is None and raw_count is None:
            parse_failures += 1
        cur.execute(
            'INSERT INTO frequency_summary VALUES (?,?,?,?,?,?,?,?,?,?)',
            (obs_id, headword_id, dataset, family, edition, representation,
             rank, freq, raw_count, json.dumps(extra, ensure_ascii=False)))
        inserted += 1
    dst.commit()
    report['layer2']['frequency_summary_rows'] = inserted
    report['layer2']['frequency_summary_skipped_by_dataset'] = skipped_by_dataset
    report['layer2']['frequency_summary_parse_failures'] = parse_failures
    report['layer2']['frequency_summary_total_observations_considered'] = len(rows)


def build_inflection_candidates(dst, stage3_dir, report):
    records = load_jsonl(stage3_dir / 'inflection_candidates.jsonl')
    cur = dst.cursor()
    attempted, missing_lemma = 0, 0
    known_ids = {r[0] for r in dst.execute('SELECT id FROM headwords')}
    for rec in records:
        form_id = rec['group_id']
        if form_id not in known_ids:
            continue
        for linked in rec.get('linked_lemmas', []):
            lemma_id = linked.get('lemma_group_id')
            if lemma_id not in known_ids:
                missing_lemma += 1
                continue
            cur.execute(
                'INSERT OR IGNORE INTO inflection_candidates VALUES (?,?,?,?,?)',
                (form_id, lemma_id, rec['form_kind'], rec.get('semantic_equivalence', 'pending_sense_check'),
                 json.dumps({'lemma': linked.get('lemma'), 'pos_raw': linked.get('pos_raw'),
                             'note': rec.get('note')}, ensure_ascii=False)))
            attempted += 1
    dst.commit()
    actual_rows = dst.execute('SELECT COUNT(*) FROM inflection_candidates').fetchone()[0]
    report['layer2']['inflection_candidates_source_records'] = len(records)
    report['layer2']['inflection_candidates_insert_attempts'] = attempted
    report['layer2']['inflection_candidates_rows'] = actual_rows
    report['layer2']['inflection_candidates_deduplicated_by_pk'] = attempted - actual_rows
    report['layer2']['inflection_candidates_missing_lemma_refs'] = missing_lemma


def build_expressions(dst, stage3_dir, report):
    cur = dst.cursor()
    counts = {}

    idioms = load_jsonl(stage3_dir / 'idioms.jsonl')
    for rec in idioms:
        cur.execute('INSERT INTO expressions VALUES (?,?,?,?,?,?,?)', (
            rec['id'], rec['category'], rec['expression'], rec['source'],
            json.dumps(rec['locator'], ensure_ascii=False), rec['status'],
            json.dumps({'body_lines': rec.get('body_lines', [])}, ensure_ascii=False)))
    counts['idioms'] = len(idioms)

    phrases = load_jsonl(stage3_dir / 'phrase_list.jsonl')
    for rec in phrases:
        extra = {k: rec[k] for k in ('integrated_rank', 'frequency_per_100_million_raw',
                                      'genre_ratings', 'source_example') if k in rec}
        cur.execute('INSERT INTO expressions VALUES (?,?,?,?,?,?,?)', (
            rec['id'], rec['category'], rec['expression'], rec['source'],
            json.dumps(rec['locator'], ensure_ascii=False), rec['status'],
            json.dumps(extra, ensure_ascii=False)))
    counts['phrase_list'] = len(phrases)

    phave = load_jsonl(stage3_dir / 'phave.jsonl')
    sense_rows = 0
    for rec in phave:
        extra = {'source_rank': rec.get('source_rank'), 'source_pages': rec.get('source_pages')}
        cur.execute('INSERT INTO expressions VALUES (?,?,?,?,?,?,?)', (
            rec['id'], rec['category'], rec['expression'], rec['source'],
            json.dumps({'source_pages': rec.get('source_pages')}, ensure_ascii=False), rec['status'],
            json.dumps(extra, ensure_ascii=False)))
        for sense in rec.get('senses', []):
            sense_id = f"{rec['id']}-s{sense.get('source_sense_number')}"
            cur.execute('INSERT INTO expression_senses VALUES (?,?,?,?,?,?,?)', (
                sense_id, rec['id'], sense.get('source_sense_number'),
                sense.get('definition_en'), sense.get('source_example_text'),
                to_float(sense.get('source_percentage')), sense.get('status', 'parsed_needs_review')))
            sense_rows += 1
    counts['phave'] = len(phave)
    counts['phave_senses'] = sense_rows

    dialogues = load_jsonl(stage3_dir / 'dialogue_turns.jsonl')
    for rec in dialogues:
        extra = {'previous_turn': rec.get('previous_turn'), 'next_turn': rec.get('next_turn'),
                 'short_phrase_candidate': rec.get('short_phrase_candidate')}
        cur.execute('INSERT INTO dialogue_turns VALUES (?,?,?,?,?,?,?,?,?)', (
            rec['id'], rec['text'], rec.get('speaker'), rec.get('dialogue_id'), rec.get('topic'),
            rec['locator']['file'], rec['locator']['page'], rec['status'],
            json.dumps(extra, ensure_ascii=False)))
    counts['dialogue_turns'] = len(dialogues)

    dst.commit()
    report['layer3'] = counts


def build_sources(dst, source_rights_path, report):
    entries = json.loads(source_rights_path.read_text(encoding='utf-8'))
    cur = dst.cursor()
    seen_keys = set()
    for entry in entries:
        tier = STATUS_TO_TIER.get(entry['status'], 'blocked_pending_review')
        cur.execute('INSERT INTO sources VALUES (?,?,?,?,?,?,?)', (
            entry['source'], entry.get('url'), entry.get('checked'), entry['status'],
            entry.get('license'), entry.get('note'), tier))
        seen_keys.add(entry['source'])

    # NGSL-31k-research has no dedicated entry in source_rights.json; add it explicitly as
    # unresolved rather than silently reusing the 'NGSL 1.2' determination.
    if 'NGSL-31k-research (unlisted)' not in seen_keys:
        cur.execute('INSERT INTO sources VALUES (?,?,?,?,?,?,?)', (
            'NGSL-31k-research (unlisted)', 'https://www.newgeneralservicelist.com/new-general-service-list',
            None, 'unresolved',
            None, 'No dedicated source_rights.json entry for the 31k research-extension list; '
                  'do not assume the NGSL 1.2 determination applies to it.',
            'blocked_pending_review'))

    known_sources = {r[0] for r in dst.execute('SELECT source_key FROM sources')}
    unmapped_targets = []
    for literal, source_key in DATASET_SOURCE_MAP.items():
        if source_key not in known_sources:
            unmapped_targets.append((literal, source_key))
            continue
        cur.execute('INSERT OR IGNORE INTO dataset_source_map VALUES (?,?)', (literal, source_key))
    dst.commit()
    report['layer4']['sources'] = len(known_sources)
    report['layer4']['dataset_source_map_rows'] = len(DATASET_SOURCE_MAP) - len(unmapped_targets)
    report['layer4']['dataset_source_map_unmapped'] = unmapped_targets


def verify_dataset_source_coverage(dst, report):
    """Every literal value actually present in the data must have a mapping row; otherwise
    it would silently fall outside the fail-closed distribution views without being reported."""
    literal_sources = [
        ("SELECT DISTINCT dataset FROM observations", 'observations.dataset'),
        ("SELECT DISTINCT file FROM provenance", 'provenance.file'),
        ("SELECT DISTINCT file FROM document_pages", 'document_pages.file'),
        ("SELECT DISTINCT source FROM expressions", 'expressions.source'),
        ("SELECT DISTINCT source_file FROM dialogue_turns", 'dialogue_turns.source_file'),
    ]
    mapped = {r[0] for r in dst.execute('SELECT dataset_or_source FROM dataset_source_map')}
    gaps = {}
    for query, label in literal_sources:
        values = {r[0] for r in dst.execute(query) if r[0] is not None}
        missing = sorted(values - mapped)
        if missing:
            gaps[label] = missing
    report['layer4']['unmapped_literal_values_found_in_data'] = gaps


def build_vocabulary_classification(dst, report):
    """Only the '활용형' category is assigned automatically, because it is the only category
    with direct evidence already in the data (a non-self form_links row). Everything else is
    left as '판정 불확실' by design -- no proper-noun/abbreviation/archaic-word list exists yet."""
    cur = dst.cursor()
    assigned_at = now_iso()
    headword_ids = [r[0] for r in dst.execute('SELECT id FROM headwords')]
    inflected = dst.execute("""
        SELECT form_headword_id, GROUP_CONCAT(DISTINCT lemma_headword_id) FROM form_links
        WHERE form_headword_id != lemma_headword_id GROUP BY form_headword_id
    """).fetchall()
    inflected_map = {row[0]: row[1] for row in inflected}

    rows = []
    for hid in headword_ids:
        if hid in inflected_map:
            rows.append((
                hid, '활용형', 'rule_based',
                'Stage2 form_links에 원자료 제공 활용형 연결 증거 존재 (자기참조 제외)',
                json.dumps({'linked_lemma_headword_ids': inflected_map[hid].split(',')}, ensure_ascii=False),
                RULE_VERSION, assigned_at))
        else:
            rows.append((
                hid, '판정 불확실', 'uncertain',
                '현재 보유한 데이터만으로는 14개 분류 중 어느 것도 근거를 갖추지 못함 '
                '(인명/지명/브랜드/기관명/약어/오탈자/고어/전문어휘 판정용 외부 목록 없음)',
                None, RULE_VERSION, assigned_at))
    cur.executemany('INSERT INTO vocabulary_classification VALUES (?,?,?,?,?,?,?)', rows)
    dst.commit()
    counts = dst.execute(
        'SELECT category, COUNT(*) FROM vocabulary_classification GROUP BY category ORDER BY 2 DESC').fetchall()
    report['filtering'] = {'category_counts': counts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage2', type=Path, default=Path('../nativelex_stage2/output/nativelex_staging.sqlite'))
    parser.add_argument('--stage3', type=Path, default=Path('../data_engine/output'))
    parser.add_argument('--source-rights', type=Path, default=Path('../data_engine/source_rights.json'))
    parser.add_argument('--out', type=Path, default=Path('output'))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    final_path = args.out / 'nativelex_integrated.sqlite'
    pending_path = args.out / 'nativelex_integrated.pending.sqlite'
    pending_path.unlink(missing_ok=True)

    src = sqlite3.connect(f'file:{args.stage2.resolve()}?mode=ro', uri=True)
    dst = sqlite3.connect(pending_path)
    dst.executescript(SCHEMA)

    report = {'built_at': now_iso(), 'layer1': {}, 'layer2': {}, 'layer3': {}, 'layer4': {}, 'filtering': {}}
    copy_layer1(src, dst, report)
    build_frequency_summary(dst, report)
    build_inflection_candidates(dst, args.stage3, report)
    build_expressions(dst, args.stage3, report)
    build_sources(dst, args.source_rights, report)
    verify_dataset_source_coverage(dst, report)
    build_vocabulary_classification(dst, report)

    assert dst.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    fk_violations = dst.execute('PRAGMA foreign_key_check').fetchall()
    assert not fk_violations, f'foreign key violations: {fk_violations}'

    dst.commit()
    dst.close()
    src.close()
    pending_path.replace(final_path)
    (args.out / 'build_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
