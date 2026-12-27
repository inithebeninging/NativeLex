#!/usr/bin/env python3
"""Stage 14 article-selection pipeline (task #157).

Goal: "실제 원문에서 학습 의미가 일치하는 표현 3~5개를 포함한 글을 우선 선정하라." Generalizes the
ad-hoc, one-off SQL queries used manually in the earlier Pilot50 article pass into a repeatable
scan: for a given list of target headwordIds, find real passages in Stage6b's
corpus_expansion.sqlite where 3-5 of them genuinely co-occur within a short span of text, ranked
and pre-trimmed to the product's two length tiers (일반 450단어 · 특별 장문 800단어).

This tool only SURFACES candidates with real provenance (document title/author/register/genre,
exact sentence_ids) -- it never assembles or rewrites prose, and a human/editorial pass still
makes the final content-safety and coherence call before any candidate becomes a real Article
(see stage14/data/articles/*.json and articleValidator.ts for that downstream, AI-reviewed step).

Usage:
    python3 find_article_passages.py --bundle ../../stage10/data/pilot50_bundle.json \\
        --corpus-db ../../stage6b/output/corpus_expansion.sqlite \\
        --headwords address,bear,running --out ../data/automation/article_candidates.json \\
        --window-paragraphs 10 --min-matches 3 --max-matches 5
"""
import argparse
import json
import sqlite3
from collections import defaultdict
from pathlib import Path

GENERAL_CAP_WORDS = 450
SPECIAL_CAP_WORDS = 800
MIN_CONFIDENCE = {"high", "medium"}


def load_bundle_headword_ids(bundle_path: Path, spellings: list[str]) -> dict[str, str]:
    with open(bundle_path, "r", encoding="utf-8") as f:
        bundle = json.load(f)
    by_spelling = {c["word"]["spelling"]: hid for hid, c in bundle["cards"].items()}
    missing = [s for s in spellings if s not in by_spelling]
    if missing:
        raise SystemExit(f"not in bundle: {missing}")
    return {s: by_spelling[s] for s in spellings}


def fetch_occurrences(db_path: Path, headword_ids: list[str]) -> list[dict]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    placeholders = ",".join("?" for _ in headword_ids)
    cur.execute(
        f"""
        SELECT wo.headword_id, wo.sentence_id, wo.original_surface, wo.confidence,
               s.document_id, s.paragraph_index, s.sentence_order, s.original_text, s.token_count
        FROM word_occurrences wo
        JOIN sentences s ON wo.sentence_id = s.sentence_id
        WHERE wo.headword_id IN ({placeholders})
          AND wo.review_status = 'auto_ok'
          AND wo.named_entity_flag = 0
          AND s.paragraph_index IS NOT NULL
        """,
        headword_ids,
    )
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return [r for r in rows if r["confidence"] in MIN_CONFIDENCE]


def document_metadata(db_path: Path, document_ids: list[str]) -> dict[str, dict]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    placeholders = ",".join("?" for _ in document_ids)
    cur.execute(f"SELECT document_id, original_title, author, publication_date, genre, register FROM documents WHERE document_id IN ({placeholders})", document_ids)
    return {r["document_id"]: dict(r) for r in cur.fetchall()}


def sentences_in_window(db_path: Path, document_id: str, paragraph_start: int, paragraph_end: int) -> list[dict]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cur.execute(
        "SELECT sentence_id, paragraph_index, sentence_order, original_text, token_count, quality_flags "
        "FROM sentences WHERE document_id = ? AND paragraph_index BETWEEN ? AND ? "
        "ORDER BY paragraph_index, sentence_order",
        (document_id, paragraph_start, paragraph_end),
    )
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    # "no_terminal_punctuation"/"too_short_fragment"-flagged rows are exactly the kind of broken
    # OCR/scan artifacts Stage6b's own quality_flags already identifies -- skip them rather than
    # assembling a passage out of fragments.
    return [r for r in rows if "no_terminal_punctuation" not in (r["quality_flags"] or "") and "too_short_fragment" not in (r["quality_flags"] or "")]


def find_windows(occurrences: list[dict], window_paragraphs: int, min_matches: int, max_matches: int) -> list[dict]:
    by_doc = defaultdict(list)
    for o in occurrences:
        by_doc[o["document_id"]].append(o)

    candidates = []
    for doc_id, occs in by_doc.items():
        paragraphs = sorted({o["paragraph_index"] for o in occs})
        seen_window_starts = set()
        for p in paragraphs:
            if p in seen_window_starts:
                continue
            window = (p, p + window_paragraphs - 1)
            in_window = [o for o in occs if window[0] <= o["paragraph_index"] <= window[1]]
            distinct_headwords = {o["headword_id"] for o in in_window}
            if min_matches <= len(distinct_headwords) <= max_matches:
                candidates.append({
                    "documentId": doc_id,
                    "paragraphStart": window[0],
                    "paragraphEnd": window[1],
                    "matchedHeadwordIds": sorted(distinct_headwords),
                    "matchCount": len(distinct_headwords),
                    "occurrences": [{"headwordId": o["headword_id"], "surface": o["original_surface"], "sentenceId": o["sentence_id"]} for o in in_window],
                })
                # Skip ahead past this window so we don't emit many near-duplicate overlapping
                # windows for the same real passage.
                for pp in range(window[0], window[1] + 1):
                    seen_window_starts.add(pp)
    return candidates


def assemble_passage(db_path: Path, candidate: dict, cap_words: int) -> dict | None:
    """Picks the contiguous run of complete sentences (<= cap_words) inside the window that keeps
    the MOST distinct target headwords, then the most words -- rather than always the window's
    first sentences, which used to drop most of the matches the window was chosen for."""
    sentences = sentences_in_window(db_path, candidate["documentId"], candidate["paragraphStart"], candidate["paragraphEnd"])
    if not sentences:
        return None
    hits = defaultdict(set)
    for o in candidate["occurrences"]:
        hits[o["sentenceId"]].add(o["headwordId"])
    lengths = [len(s["original_text"].split()) for s in sentences]
    best = None
    for start in range(len(sentences)):
        words, covered = 0, set()
        for end in range(start, len(sentences)):
            if words + lengths[end] > cap_words and end > start:
                break
            words += lengths[end]
            covered |= hits.get(sentences[end]["sentence_id"], set())
            key = (len(covered), words)
            if best is None or key > best[0]:
                best = (key, start, end, set(covered))
    (_, word_count), start, end, covered = best
    chosen = sentences[start:end + 1]
    kept_ids = {s["sentence_id"] for s in chosen}
    return {**candidate,
            "matchedHeadwordIds": sorted(covered),
            "matchCount": len(covered),
            "occurrences": [o for o in candidate["occurrences"] if o["sentenceId"] in kept_ids],
            "sentenceIds": [s["sentence_id"] for s in chosen],
            "text": " ".join(s["original_text"] for s in chosen), "wordCount": word_count, "sentenceCount": len(chosen)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--corpus-db", required=True)
    parser.add_argument("--headwords", required=True, help="comma-separated spellings to search for co-occurrence")
    parser.add_argument("--out", required=True)
    parser.add_argument("--window-paragraphs", type=int, default=10)
    parser.add_argument("--min-matches", type=int, default=3)
    parser.add_argument("--max-matches", type=int, default=5)
    parser.add_argument("--length-tier", choices=["general", "special_long_form"], default="general")
    args = parser.parse_args()

    bundle_path = Path(args.bundle)
    db_path = Path(args.corpus_db)
    spellings = [s.strip() for s in args.headwords.split(",")]
    by_spelling = load_bundle_headword_ids(bundle_path, spellings)
    headword_ids = list(by_spelling.values())
    id_to_spelling = {v: k for k, v in by_spelling.items()}

    occurrences = fetch_occurrences(db_path, headword_ids)
    windows = find_windows(occurrences, args.window_paragraphs, args.min_matches, args.max_matches)

    cap = GENERAL_CAP_WORDS if args.length_tier == "general" else SPECIAL_CAP_WORDS
    doc_ids = sorted({w["documentId"] for w in windows})
    meta = document_metadata(db_path, doc_ids)

    assembled = []
    for w in windows:
        passage = assemble_passage(db_path, w, cap)
        if not passage or passage["wordCount"] < 50:  # too thin to be a real reading passage
            continue
        doc_meta = meta.get(w["documentId"], {})
        assembled.append({
            **passage,
            "matchedSpellings": [id_to_spelling[h] for h in passage["matchedHeadwordIds"]],
            "documentTitle": doc_meta.get("original_title"),
            "documentAuthor": doc_meta.get("author"),
            "documentGenre": doc_meta.get("genre"),
            "documentRegister": doc_meta.get("register"),
            "lengthTier": args.length_tier,
            "lengthCap": cap,
        })

    # Prefer more matched expressions first, then passages that use more of the available cap
    # (a 60-word fragment technically "fits" but isn't a real reading passage).
    assembled.sort(key=lambda a: (-a["matchCount"], -a["wordCount"]))

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(assembled, f, indent=2, ensure_ascii=False)
    print(f"{len(assembled)} candidate passage(s) written to {out_path}")
    for a in assembled[:5]:
        print(f"  [{a['matchCount']} matches: {', '.join(a['matchedSpellings'])}] {a['documentTitle']!r} by {a['documentAuthor']} -- {a['wordCount']} words")


if __name__ == "__main__":
    main()
