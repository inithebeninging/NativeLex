"""Stage 6B Tatoeba re-ingestion, fixing two Stage 6 design issues and adding targeted
acquisition, all within the NEW stage6b shard (Stage 6's own corpus.sqlite is never touched):

1. Provenance fix (section 6): Stage 6 lumped every single Tatoeba sentence under ONE fake
   shared "document". Here each Tatoeba sentence becomes its OWN independent document, carrying
   its real Tatoeba sentence_id, contributing username (as `author`), and the correct license
   (most rows CC BY 2.0 FR; Tatoeba does not expose per-row CC0 status in this export, so we
   record the file-level license and flag it, rather than guessing which individual rows are
   CC0). Tatoeba sentences are independent utterances, not a running document -- so they are
   marked is_continuous_document=0 and no fabricated "previous/next sentence" relationship is
   recorded.

2. Targeted acquisition (section 3): reads the gap/priority word list produced by
   coverage_gaps.py and streams the REMAINING (not yet sampled by Stage 6) Tatoeba lines ONCE,
   doing a cheap whitespace-token set-membership pre-filter before running spaCy -- this is a
   single streaming pass over the whole remaining pool, not one lookup per word. Matches are
   tagged acquisition_mode='targeted_acquisition' and kept in a separate bucket from
   acquisition_mode='general_sample' expansion rows, so occurrence counts from the two are
   never silently treated as natural-language frequency (section 3's explicit warning).
"""
import bz2
import hashlib
import json
import random
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from normalize import normalize_with_offsets  # noqa: E402


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _norm(text):
    return ' '.join(text.strip().split())


def register_source(con, already_in_stage6_count):
    now = datetime.now(timezone.utc).isoformat()
    con.execute('INSERT OR IGNORE INTO corpus_sources VALUES (?,?,?,?,?,?,?,?)', (
        'tatoeba_v2', 'Tatoeba English sentences (Stage 6B additional sampling)',
        'https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2',
        'retrieved 2026-12-15 weekly export', 'CC BY 2.0 FR (파일 단위 라이선스; 행 단위 CC0 여부는 '
        '이 export에 노출되지 않아 전부 CC BY 2.0 FR로 보수적으로 취급)', 'allowed_with_conditions',
        'Tatoeba.org 개별 기여자 (documents.author에 사용자명 보존)', now))
    con.commit()


def load_shuffled_lines(tsv_bz2_path, seed=20261215):
    with bz2.open(tsv_bz2_path, 'rt', encoding='utf-8') as f:
        lines = f.readlines()
    rng = random.Random(seed)
    indices = list(range(len(lines)))
    rng.shuffle(indices)
    return lines, indices


def already_satisfied_counts(con, token_to_words):
    """How many existing targeted_acquisition sentences (from a prior run) already contain each
    priority word -- without this, re-running would refill every word's quota from scratch and
    keep adding more sentences forever (the idempotency bug this function exists to prevent)."""
    counts = {}
    for (text,) in con.execute(
            "SELECT original_text FROM sentences WHERE acquisition_mode='targeted_acquisition'"):
        tokens = set(re.findall(r"[A-Za-z']+", text))
        for tok in tokens:
            for w in token_to_words.get(tok, ()):
                counts[w] = counts.get(w, 0) + 1
    return counts


def ingest_targeted(con, lines, indices, start_rank, end_rank, token_to_words, quota_by_word,
                     existing_hashes, report):
    """Per-word quota cap: a sentence is kept only while at least one of the priority words it
    contains still has remaining quota. Prevents a handful of moderately common gap words from
    drowning out the genuinely rare Pilot50/Beta600 targets this pass exists for."""
    source_id = 'tatoeba_v2'
    rows, loc_rows, new_hashes = [], [], set()
    already = already_satisfied_counts(con, token_to_words)
    remaining = {w: max(0, q - already.get(w, 0)) for w, q in quota_by_word.items()}
    remaining = {w: q for w, q in remaining.items() if q > 0}
    report.setdefault('_already_satisfied_from_prior_runs', len(quota_by_word) - len(remaining))
    considered, matched, satisfied_words = 0, 0, 0
    for rank in range(start_rank, min(end_rank, len(indices))):
        if not remaining:
            break
        idx = indices[rank]
        parts = lines[idx].rstrip('\n').split('\t')
        if len(parts) < 3 or parts[1] != 'eng':
            continue
        tatoeba_id, _lang, text = parts[0], parts[1], parts[2]
        username = parts[3] if len(parts) > 3 and parts[3] != '\\N' else 'unknown'
        considered += 1
        tokens = set(re.findall(r"[A-Za-z']+", text))
        needed_words = {w for tok in tokens for w in token_to_words.get(tok, ()) if remaining.get(w, 0) > 0}
        if not needed_words:
            continue
        matched += 1
        norm, offmap = normalize_with_offsets(text)
        content_hash = hashlib.sha256(_norm(text).casefold().encode()).hexdigest()[:24]
        if content_hash not in existing_hashes and content_hash not in new_hashes:
            for w in needed_words:
                remaining[w] -= 1
                if remaining[w] <= 0:
                    del remaining[w]
                    satisfied_words += 1
        else:
            loc_rows.append((_id('loc', tatoeba_id), content_hash, 'duplicate_of_existing', 'n/a', source_id, rank))
            continue
        new_hashes.add(content_hash)
        doc_id = _id('tatoeba_v2_doc', tatoeba_id)
        con.execute('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
            doc_id, source_id, None, username, None, None, None, 'conversational_written',
            'en-mixed', f'tatoeba_sentence_id:{tatoeba_id}', 'tatoeba per-language export row',
            0, None, None))
        sid = _id('tatoeba_v2', tatoeba_id)
        rows.append((sid, doc_id, text, norm, json.dumps(offmap), None, None, None, rank,
                     None, None, content_hash, 'targeted_acquisition'))
        if len(rows) >= 5000:
            con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
            con.commit()
            rows = []
    con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.executemany('INSERT OR IGNORE INTO sentence_source_locations VALUES (?,?,?,?,?,?)', loc_rows)
    con.commit()
    report['targeted_acquisition'] = {
        'lines_considered': considered, 'lines_matched_and_kept': matched,
        'words_fully_satisfied': satisfied_words, 'words_with_quota_at_start': len(quota_by_word),
        'words_still_short_at_end': len(remaining),
    }


def ingest(con, lines, indices, start_rank, end_rank, mode, word_filter_set, existing_hashes,
           report_key, report):
    source_id = 'tatoeba_v2'
    rows, loc_rows, new_hashes = [], [], set()
    considered, matched = 0, 0
    for rank in range(start_rank, min(end_rank, len(indices))):
        idx = indices[rank]
        parts = lines[idx].rstrip('\n').split('\t')
        if len(parts) < 3 or parts[1] != 'eng':
            continue
        tatoeba_id, _lang, text = parts[0], parts[1], parts[2]
        username = parts[3] if len(parts) > 3 and parts[3] != '\\N' else 'unknown'
        considered += 1
        if word_filter_set is not None:
            tokens = set(re.findall(r"[A-Za-z']+", text))
            if not (tokens & word_filter_set):
                continue
        matched += 1
        norm, offmap = normalize_with_offsets(text)
        content_hash = hashlib.sha256(_norm(text).casefold().encode()).hexdigest()[:24]
        if content_hash in existing_hashes or content_hash in new_hashes:
            loc_rows.append((_id('loc', tatoeba_id), content_hash, 'duplicate_of_existing', 'n/a', source_id, rank))
            continue
        new_hashes.add(content_hash)
        doc_id = _id('tatoeba_v2_doc', tatoeba_id)
        con.execute('INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
            doc_id, source_id, None, username, None, None, None, 'conversational_written',
            'en-mixed', f'tatoeba_sentence_id:{tatoeba_id}', 'tatoeba per-language export row',
            0, None, None))
        sid = _id('tatoeba_v2', tatoeba_id)
        rows.append((sid, doc_id, text, norm, json.dumps(offmap), None, None, None, rank,
                     None, None, content_hash, mode))
    con.executemany('INSERT OR IGNORE INTO sentences VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    con.executemany('INSERT OR IGNORE INTO sentence_source_locations VALUES (?,?,?,?,?,?)', loc_rows)
    con.commit()
    report[report_key] = {'considered': considered, 'matched_filter': matched,
                            'new_sentences_inserted': len(rows), 'duplicates_skipped': len(loc_rows)}


if __name__ == '__main__':
    import argparse
    import sqlite3
    from schema import init_db
    ROOT = Path(__file__).resolve().parent.parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', type=Path, default=Path('output/corpus_expansion.sqlite'))
    parser.add_argument('--tatoeba-tsv-bz2', type=Path,
                         default=ROOT / 'stage6' / 'corpus_sources' / 'eng_sentences_detailed.tsv.bz2')
    parser.add_argument('--stage6-db', type=Path, default=ROOT / 'stage6' / 'output' / 'corpus.sqlite')
    parser.add_argument('--gap-json', type=Path, default=Path('output/coverage_gaps.json'))
    parser.add_argument('--pilot-csv', type=Path, default=ROOT / 'stage5c' / 'output' / 'pilot_50.csv')
    parser.add_argument('--beta-csv', type=Path, default=ROOT / 'stage5c' / 'output' / 'beta_600_candidates.csv')
    parser.add_argument('--general-target-rank-end', type=int, default=250000,
                         help='General sample grows up to this rank in the shared shuffle order')
    args = parser.parse_args()

    con = sqlite3.connect(args.db, uri=True)
    init_db(con)
    con.execute(f"ATTACH DATABASE 'file:{args.stage6_db.resolve()}?mode=ro' AS s6")
    existing_hashes = {r[0] for r in con.execute('SELECT content_hash FROM s6.sentences')}
    existing_hashes |= {r[0] for r in con.execute('SELECT content_hash FROM sentences')}
    register_source(con, len(existing_hashes))

    lines, indices = load_shuffled_lines(args.tatoeba_tsv_bz2)
    report = {}

    gap = json.loads(args.gap_json.read_text(encoding='utf-8')) if args.gap_json.exists() else None
    if gap:
        import csv
        pilot_words = {row['spelling'] for row in csv.DictReader(open(args.pilot_csv, encoding='utf-8-sig'))} \
            if args.pilot_csv.exists() else set()
        beta_words = {row['spelling'] for row in csv.DictReader(open(args.beta_csv, encoding='utf-8-sig'))} \
            if args.beta_csv.exists() else set()
        quota_by_word, token_to_words = {}, {}
        for w in gap['priority_words']:
            quota = 30 if w in pilot_words else (20 if w in beta_words else 10)
            quota_by_word[w] = quota
            token_to_words.setdefault(w, []).append(w)
            for f in gap.get('priority_forms', {}).get(w, []):
                token_to_words.setdefault(f, []).append(w)
        # Targeted pass scans the remaining pool with a per-word quota cap, so a handful of
        # moderately common gap words cannot drown out genuinely rare Pilot50/Beta600 targets.
        ingest_targeted(con, lines, indices, 100000, len(indices), token_to_words, quota_by_word,
                         existing_hashes, report)
        existing_hashes |= {r[0] for r in con.execute(
            "SELECT content_hash FROM sentences WHERE acquisition_mode='targeted_acquisition'")}

    # General expansion: next unused ranks, no word filter, grows the general sample toward the
    # configured milestone (not forced -- see report for how many were actually available/kept).
    ingest(con, lines, indices, 100000, args.general_target_rank_end, 'general_sample',
           None, existing_hashes, 'general_expansion', report)

    con.close()
    print(json.dumps(report, ensure_ascii=False, indent=2))
