"""Audit NativeLex source files and build a lossless lexical staging database.
Run: python preprocess.py --sources ../nativelex_sources --out output
Dependencies: openpyxl, pypdf. No model/API calls.
"""
import argparse
import csv
import hashlib
import io
import json
import re
import sqlite3
import unicodedata
import zipfile
from collections import Counter
from pathlib import Path

import openpyxl
from pypdf import PdfReader


def normalized(text):
    # Case is meaningful (US/us, May/may). Preserve it and all punctuation.
    return ' '.join(unicodedata.normalize('NFC', str(text)).split())


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def source_text(path):
    content = path.read_bytes()
    try:
        return content.decode('utf-8-sig'), 'utf-8-sig'
    except UnicodeDecodeError:
        return content.decode('cp1252'), 'cp1252'


def csv_rows(path):
    text, _ = source_text(path)
    lines = text.splitlines(keepends=True)
    return csv.reader(io.StringIO(''.join(line for line in lines if not line.startswith('##'))))


def xlsx_rows(path, sheet):
    book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        rows = book[sheet].iter_rows(values_only=True)
        headers = next(rows)
        for number, row in enumerate(rows, 2):
            record = {str(k): v for k, v in zip(headers, row) if k is not None}
            # Excel stores the English words TRUE/FALSE as Boolean cells in these files.
            # Interpret only lexical columns this way; preserve original cell types in metadata.
            for key in ('lemma', 'Lemma', 'word', 'Word'):
                if isinstance(record.get(key), bool):
                    record[key + '_excel_original_type'] = 'boolean'
                    record[key] = str(record[key]).lower()
            if any(v is not None for v in record.values()):
                yield number, record
    finally:
        book.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sources', type=Path, required=True)
    parser.add_argument('--out', type=Path, default=Path('output'))
    args = parser.parse_args()
    raw = args.sources / 'raw'
    args.out.mkdir(parents=True, exist_ok=True)
    db_path = args.out / 'nativelex_staging.sqlite'
    # Build separately so an interrupted run does not replace the previous result.
    pending = args.out / 'nativelex_staging.pending.sqlite'
    pending.unlink(missing_ok=True)
    db = sqlite3.connect(pending)
    db.executescript('''
    PRAGMA foreign_keys=ON;
    CREATE TABLE spelling_groups (
      id TEXT PRIMARY KEY, spelling TEXT UNIQUE NOT NULL, casefold_key TEXT NOT NULL);
    CREATE TABLE lexical_units (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES spelling_groups(id),
      pos_raw TEXT NOT NULL, representation TEXT NOT NULL,
      sense_status TEXT NOT NULL DEFAULT 'unresolved',
      UNIQUE(group_id,pos_raw,representation));
    CREATE TABLE observations (
      id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES lexical_units(id),
      dataset TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE provenance (
      observation_id TEXT NOT NULL REFERENCES observations(id), file TEXT NOT NULL,
      locator TEXT NOT NULL, UNIQUE(observation_id,file,locator));
    CREATE TABLE form_links (
      id TEXT PRIMARY KEY, form_group TEXT NOT NULL REFERENCES spelling_groups(id),
      lemma_group TEXT NOT NULL REFERENCES spelling_groups(id), pos_raw TEXT NOT NULL,
      evidence_json TEXT NOT NULL);
    CREATE TABLE definition_candidates (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES spelling_groups(id),
      definition TEXT NOT NULL, source TEXT NOT NULL, locator TEXT NOT NULL,
      sense_status TEXT NOT NULL DEFAULT 'unresolved');
    CREATE TABLE document_pages (
      file TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY(file,page));
    CREATE INDEX casefold_candidates ON spelling_groups(casefold_key);
    CREATE INDEX units_by_group ON lexical_units(group_id);
    ''')
    counts = Counter()
    inventory = []
    manifest = json.loads((args.sources / 'manifest.json').read_text())
    urls = {r['file']: r for r in manifest if r.get('status') == 'downloaded'}

    def group(word):
        spelling = normalized(word)
        identity = digest(spelling)
        db.execute('INSERT OR IGNORE INTO spelling_groups VALUES (?,?,?)',
                   (identity, spelling, spelling.casefold()))
        return identity

    def observe(word, pos, representation, dataset, payload, file, locator):
        if not isinstance(word, str) or not word.strip():
            counts['skipped_nonlexical_rows'] += 1
            return
        g = group(word)
        pos = str(pos or '')
        unit = digest([g, pos, representation])
        db.execute('INSERT OR IGNORE INTO lexical_units(id,group_id,pos_raw,representation) VALUES (?,?,?,?)',
                   (unit, g, pos, representation))
        identity = digest([unit, dataset, payload])
        cursor = db.execute('INSERT OR IGNORE INTO observations VALUES (?,?,?,?)',
                            (identity, unit, dataset, json.dumps(payload, ensure_ascii=False)))
        counts['parsed_lexical_rows'] += 1
        counts['exact_duplicate_observations'] += int(cursor.rowcount == 0)
        db.execute('INSERT OR IGNORE INTO provenance VALUES (?,?,?)',
                   (identity, file, str(locator)))

    # Audit every file, including parallel formats deliberately not double-imported.
    for path in sorted(raw.iterdir()):
        rel = 'raw/' + path.name
        entry = {'file': rel, 'bytes': path.stat().st_size,
                 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                 'url': urls.get(rel, {}).get('url'), 'format': path.suffix,
                 'processing': 'reference_only'}
        if path.suffix == '.xlsx':
            book = openpyxl.load_workbook(path, read_only=True, data_only=True)
            entry['sheets'] = [{'name': s.title, 'rows_including_blanks': s.max_row,
                                'columns': s.max_column} for s in book]
            book.close()
        elif path.suffix == '.pdf':
            reader = PdfReader(path)
            entry['pages'] = len(reader.pages)
            for page, content in enumerate(reader.pages, 1):
                db.execute('INSERT INTO document_pages VALUES (?,?,?)',
                           (rel, page, content.extract_text() or ''))
            entry['processing'] = 'page_text_saved; phrase_and_sense_segmentation_pending'
        elif path.suffix == '.doc':
            entry['processing'] = 'legacy_doc_conversion_pending; original_preserved'
        elif path.suffix in {'.csv', '.txt'}:
            entry['encoding'] = source_text(path)[1]
        inventory.append(entry)

    # SUBTLEX is a word-form list without POS or sense IDs.
    with zipfile.ZipFile(raw / 'subtlex_00.zip') as archive:
        name = archive.namelist()[0]
        rows = csv.DictReader(io.StringIO(archive.read(name).decode('utf-8-sig')), delimiter='\t')
        for line, row in enumerate(rows, 2):
            observe(row['Word'], '', 'surface', 'SUBTLEX-US', row,
                    'raw/subtlex_00.zip', f'{name}:{line}')

    # These are separate source snapshots. Equal ranks with differing metrics are retained.
    selections = [
        ('coca_03.xlsx', '1 lemmas', 'COCA-top5000-lemmas', 'lemma'),
        ('coca_03.xlsx', '2 subgenres', 'COCA-top5000-subgenres', 'lemma'),
        ('coca_03.xlsx', '3 wordForms', 'COCA-top5000-form-links', 'form_link'),
        ('coca_03.xlsx', '4 forms (219k)', 'COCA-top5000-surfaces', 'surface'),
        ('coca_02.xlsx', 'Sheet1', 'COCA-sample-lemmas', 'lemma'),
        ('coca_06.xlsx', 'lemmas_60k_subgenres', 'COCA-sample-subgenres', 'lemma'),
        ('coca_08.xlsx', 'lemmas_60k_words', 'COCA-sample-form-links', 'form_link'),
        ('coca_10.xlsx', 'words_219k', 'COCA-sample-surfaces', 'surface'),
        ('ngsl_05.xlsx', 'SFI adj', 'NGSL-31k-research', 'lemma'),
    ]
    for file, sheet, dataset, representation in selections:
        for line, row in xlsx_rows(raw / file, sheet):
            word = row.get('lemma', row.get('Lemma')) if representation != 'surface' else row.get('word')
            pos = row.get('PoS', '')
            observe(word, pos, 'lemma' if representation == 'form_link' else representation,
                    dataset, row, 'raw/' + file, f'{sheet}:{line}')
            if representation == 'form_link' and isinstance(word, str) and isinstance(row.get('word'), str):
                evidence = {'file': 'raw/' + file, 'sheet': sheet, 'row': line,
                            'source_dataset': dataset, 'source_data': row}
                identity = digest(evidence)
                db.execute('INSERT INTO form_links VALUES (?,?,?,?,?)',
                           (identity, group(row['word']), group(word), str(pos or ''),
                            json.dumps(evidence, ensure_ascii=False)))

    for file, dataset in [('ngsl_00.csv', 'NGSL-1.2-stats'),
                          ('ngsl_spoken_03.csv', 'NGSL-Spoken-1.2-stats')]:
        rows = csv_rows(raw / file)
        headers = next(rows)
        for line, values in enumerate(rows, 2):
            row = dict(zip(headers, values))
            observe(row['Lemma'], '', 'lemma', dataset, row, 'raw/' + file, line)

    # Definitions remain source-specific candidates. No inferred sense equivalence.
    for line, row in xlsx_rows(raw / 'ngsl_04.xlsx', 'Sheet1'):
        word, definition = row.get('Word'), row.get('Definitons')
        if word and definition:
            db.execute('INSERT INTO definition_candidates VALUES (?,?,?,?,?,?)',
                       (digest(['ngsl', line]), group(word), definition, 'raw/ngsl_04.xlsx',
                        f'Sheet1:{line}', 'unresolved'))
    text, _ = source_text(raw / 'ngsl_spoken_04.csv')
    for line, row in enumerate(csv.DictReader(io.StringIO(text)), 2):
        db.execute('INSERT INTO definition_candidates VALUES (?,?,?,?,?,?)',
                   (digest(['ngsl-spoken', line]), group(row['Word']), row['Definition'],
                    'raw/ngsl_spoken_04.csv', str(line), 'unresolved'))

    # Educational variant lists contain homographs. Save ambiguous links, do not collapse forms.
    for file in ['ngsl_02.csv', 'ngsl_spoken_01.csv', 'ngsl_06.csv']:
        for line, row in enumerate(csv_rows(raw / file), 1):
            if not row or not row[0]:
                continue
            lemma = row[0]
            for form in row[1:]:
                if not form.strip():
                    continue
                evidence = {'file': 'raw/' + file, 'data_row': line, 'original_row': row,
                            'status': 'candidate_only; homograph_check_required'}
                db.execute('INSERT INTO form_links VALUES (?,?,?,?,?)',
                           (digest([file, line, form]), group(form), group(lemma), '',
                            json.dumps(evidence, ensure_ascii=False)))

    imported_files = {r[0] for r in db.execute('SELECT DISTINCT file FROM provenance')}
    for entry in inventory:
        if entry['file'] in imported_files:
            entry['processing'] = 'lexical_rows_imported'
        elif entry['file'] in {'raw/ngsl_04.xlsx', 'raw/ngsl_spoken_04.csv'}:
            entry['processing'] = 'definition_candidates_imported'
        elif entry['file'] in {'raw/ngsl_02.csv', 'raw/ngsl_spoken_01.csv', 'raw/ngsl_06.csv'}:
            entry['processing'] = 'candidate_form_links_imported'
    summary = dict(counts)
    for table in ['spelling_groups', 'lexical_units', 'observations', 'provenance',
                  'form_links', 'definition_candidates', 'document_pages']:
        summary[table] = db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
    summary['multi_pos_spellings'] = db.execute('''SELECT COUNT(*) FROM
        (SELECT group_id FROM lexical_units WHERE pos_raw != ''
         GROUP BY group_id HAVING COUNT(DISTINCT pos_raw)>1)''').fetchone()[0]
    summary['meaning_deduplication'] = 'pending; no semantic identities inferred from spelling/POS'
    summary['ready_for_app'] = False
    summary['integrity_check'] = db.execute('PRAGMA integrity_check').fetchone()[0]
    assert not db.execute('PRAGMA foreign_key_check').fetchall()
    # Search index only. This is not a count of known distinct meanings or final cards.
    with (args.out / 'word_index.csv').open('w', newline='', encoding='utf-8-sig') as stream:
        writer = csv.writer(stream)
        writer.writerow(['spelling', 'source_pos_codes', 'observation_count', 'sense_status'])
        query = '''SELECT g.spelling, GROUP_CONCAT(DISTINCT NULLIF(u.pos_raw,'')), COUNT(o.id)
                   FROM spelling_groups g LEFT JOIN lexical_units u ON u.group_id=g.id
                   LEFT JOIN observations o ON o.unit_id=u.id GROUP BY g.id ORDER BY g.spelling'''
        for spelling, pos, count in db.execute(query):
            writer.writerow([spelling, pos or '', count, 'unresolved'])
    with (args.out / 'review_candidates.csv').open('w', newline='', encoding='utf-8-sig') as stream:
        writer = csv.writer(stream)
        writer.writerow(['spelling', 'reason'])
        query = '''SELECT g.spelling FROM spelling_groups g JOIN lexical_units u ON g.id=u.group_id
                   WHERE u.pos_raw != '' GROUP BY g.id HAVING COUNT(DISTINCT u.pos_raw)>1'''
        for row in db.execute(query):
            writer.writerow([row[0], 'multiple source POS codes; preserve separately'])
        query = '''SELECT spelling FROM spelling_groups WHERE casefold_key IN
                   (SELECT casefold_key FROM spelling_groups GROUP BY casefold_key HAVING COUNT(*)>1)'''
        for row in db.execute(query):
            writer.writerow([row[0], 'case variant; preserve pending review'])
    db.commit()
    db.close()
    pending.replace(db_path)
    (args.out / 'inventory.json').write_text(json.dumps(inventory, ensure_ascii=False, indent=2))
    (args.out / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
