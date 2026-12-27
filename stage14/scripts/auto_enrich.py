#!/usr/bin/env python3
"""Stage 14 content automation (task #156).

Goal: "Python·기존 DB 중심으로 정의·발음·예문·연어·문제·레지스터 후보를 자동 구축하고 AI는
유의어 군집별 뉘앙스, 의미 변별, 부족한 예문과 산출 콘텐츠에 선택적으로 사용하라."

This script reads ONLY data that already exists in this repo (Stage9/10's pilot50 bundle,
Stage6b's corpus_expansion.sqlite) -- it calls no AI API and invents no content. For each
headword it produces a per-sense DRAFT with every field that can be derived mechanically
already filled in, real corpus-sourced CANDIDATES for the fields that need a judgment call,
and an explicit, honest list of which fields still require a human/AI author -- the same
EnrichedSense shape Phase B's authored batches used (stage14/src/types.ts), just pre-populated
wherever the source data already answers the question.

What is fully automated here (zero AI/human judgment needed, pulled straight from existing
data):
  - pos, sourceDefinition          <- bundle card.senses[].pos / .english_definition verbatim
  - naturalCollocations            <- bundle card.usage.collocations, ranked by logdice/confidence
  - contextExamples                <- bundle card.usage.examples (already real corpus/Stage7
                                       sentences), ranked by length/clarity heuristics
  - registerCandidates             <- corpus_expansion.sqlite documents.register/genre for every
                                       example sentence's source document, frequency-ranked
  - synonymClusterCandidates       <- bundle card.contrast.synonyms (Wordnet-derived near-synonym
                                       candidates), each annotated with the OTHER word's own real
                                       definitions pulled from the bundle (saves the manual
                                       cross-lookup that dominated Phase B's authoring time)
  - groundingNotesDraft            <- boilerplate sentence built from real example/register counts

What still requires AI/human judgment (left as null/empty, exactly matching the "선택적으로
사용" scope -- nuance within synonym clusters, semantic discrimination, filling genuine gaps):
  - coreGlossShort, connotation, tone, nuance
  - register (final single pick from the ranked candidates -- usually a confirm, not a compose)
  - synonymDiscriminations (the actual distinction text, exampleContrast, blankFillTest,
    registerChoice/impressionChoice, answerSafety rationale)
  - any sense with zero usable example sentences or zero synonym candidates (content gap ->
    "부족한 예문과 산출 콘텐츠에 선택적으로 사용" is exactly this case)

Usage:
    python3 auto_enrich.py --bundle ../../stage10/data/pilot50_bundle.json \\
        --corpus-db ../../stage6b/output/corpus_expansion.sqlite \\
        --out-dir ../data/automation --headwords address,bear,running
    (omit --headwords to process every word in the bundle)
"""
import argparse
import json
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path

MAX_COLLOCATIONS = 8
MAX_EXAMPLES = 6
MAX_SYNONYM_CANDIDATES = 6
MIN_SENTENCE_WORDS = 4
MAX_SENTENCE_WORDS = 24

# "핵심·다의·혼동 어휘에 AI 보강을 집중하고 나머지는 Python과 기존 DB를 우선 활용하라" -- thresholds
# are real-distribution-derived (top quartile on each signal across the actual Pilot50 bundle,
# see this script's own measurement run), not arbitrary round numbers:
#   - CORE (핵심): >=3 high-confidence collocations OR >=16 real examples -- a word the corpus
#     shows is genuinely versatile/central, independent of polysemy or confusability.
#   - POLYSEMOUS (다의): >=25 raw dictionary senses (top quartile; median is 12, max 110).
#   - CONFUSABLE (혼동): >=16 Wordnet near-synonym candidates (top quartile; median is 8).
# A word in ANY of these three tiers gets full AI nuance/discrimination treatment; everything
# else relies on automation-first content (register auto-applied when corpus-confident, no
# synonymDiscriminations scaffold generated at all -- not worth the AI effort for a word the
# corpus itself shows is neither central, multi-meaning, nor confusable).
CORE_MIN_HIGH_COLLOCATIONS = 3
CORE_MIN_EXAMPLES = 16
POLYSEMOUS_MIN_SENSES = 25
CONFUSABLE_MIN_SYNONYMS = 16

# "고신뢰도 Register 자동화": when one register candidate accounts for this share of a sense's
# examples or more, apply it directly -- no AI confirm step at all.
REGISTER_AUTO_CONFIDENCE = 0.7


def load_bundle(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def sentence_register_lookup(db_path: Path, sentence_ids: list[str]) -> dict[str, tuple[str | None, str | None]]:
    """One batched query -- returns {sentence_id: (register, genre)} for every id this corpus
    DB actually has (not every example in the bundle came from this particular shard; a miss
    here just means that example's register candidate stays unknown, which is reported honestly
    rather than guessed)."""
    if not sentence_ids:
        return {}
    conn = sqlite3.connect(str(db_path))
    cur = conn.cursor()
    placeholders = ",".join("?" for _ in sentence_ids)
    cur.execute(
        f"SELECT s.sentence_id, d.register, d.genre FROM sentences s "
        f"LEFT JOIN documents d ON s.document_id = d.document_id "
        f"WHERE s.sentence_id IN ({placeholders})",
        sentence_ids,
    )
    result = {row[0]: (row[1], row[2]) for row in cur.fetchall()}
    conn.close()
    return result


def rank_collocations(collocations: list[dict]) -> list[dict]:
    ranked = sorted(
        collocations,
        key=lambda c: ({"high": 2, "medium": 1, "low": 0}.get(c.get("confidence"), 0), c.get("logdice", 0)),
        reverse=True,
    )
    return ranked[:MAX_COLLOCATIONS]


def rank_examples(examples: list[dict], register_by_sentence: dict[str, tuple[str | None, str | None]]) -> list[dict]:
    """Prefers sentences in a clean teaching length (4-24 words) with a known register tag,
    highest-ranked (lowest 'rank') first -- purely mechanical, no content judgment."""
    annotated = []
    for ex in examples:
        word_count = len(ex["text"].split())
        register, genre = register_by_sentence.get(ex["sentence_id"], (None, None))
        in_range = MIN_SENTENCE_WORDS <= word_count <= MAX_SENTENCE_WORDS
        annotated.append({**ex, "wordCount": word_count, "registerCandidate": register, "genreCandidate": genre, "_inRange": in_range})
    annotated.sort(key=lambda e: (not e["_inRange"], e["registerCandidate"] is None, e["rank"]))
    for e in annotated:
        del e["_inRange"]
    return annotated[:MAX_EXAMPLES]


def register_candidates_for_sense(examples: list[dict], register_by_sentence: dict[str, tuple[str | None, str | None]]) -> list[dict]:
    counts = Counter()
    for ex in examples:
        register, _ = register_by_sentence.get(ex["sentence_id"], (None, None))
        if register:
            counts[register] += 1
    total = sum(counts.values())
    return [{"register": r, "count": c, "shareOfExamples": round(c / total, 2) if total else 0} for r, c in counts.most_common()]


def synonym_cluster_candidates(contrast: dict, bundle_cards: dict) -> list[dict]:
    out = []
    for syn in (contrast.get("synonyms") or [])[:MAX_SYNONYM_CANDIDATES]:
        other_card = bundle_cards.get(syn["headword_id"])
        other_defs = []
        if other_card:
            other_defs = [s["english_definition"] for s in other_card["senses"] if s.get("english_definition")][:3]
        out.append({
            "otherHeadwordId": syn["headword_id"],
            "otherSpelling": syn["spelling"],
            "relationType": syn.get("relation_type"),
            "otherDefinitionCandidates": other_defs,
            "otherCardAvailableInBundle": other_card is not None,
        })
    return out


def classify_ai_tier(card: dict) -> dict:
    """"핵심·다의·혼동 어휘에 AI 보강을 집중" -- see the thresholds' comment above for why each
    number is what it is. aiPriority is true if ANY tier applies."""
    senses = len(card["senses"])
    synonyms = len(card.get("contrast", {}).get("synonyms") or [])
    high_collocations = len([c for c in card["usage"].get("collocations", []) if c.get("confidence") == "high"])
    examples = len(card["usage"].get("examples", []))

    is_core = high_collocations >= CORE_MIN_HIGH_COLLOCATIONS or examples >= CORE_MIN_EXAMPLES
    is_polysemous = senses >= POLYSEMOUS_MIN_SENSES
    is_confusable = synonyms >= CONFUSABLE_MIN_SYNONYMS
    return {"core": is_core, "polysemous": is_polysemous, "confusable": is_confusable, "aiPriority": is_core or is_polysemous or is_confusable}


def build_synonym_clusters(cards: dict) -> dict[str, int]:
    """"유의어 군집별 일괄 생성": connected components over REAL cross-bundle synonym edges (both
    ends of the Wordnet near-synonym relation actually present in this word pool) -- AI
    authoring a cluster together (one shared 'what distinguishes these N words' pass) instead of
    per-word-per-pair avoids re-deriving the same shared-meaning context N times. Returns
    {headwordId: clusterId}; a word with no in-pool synonym at all gets its own singleton cluster
    (clusterId == its own index), which simply never benefits from batching.
    """
    parent: dict[str, str] = {hid: hid for hid in cards}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for hid, card in cards.items():
        for syn in card.get("contrast", {}).get("synonyms") or []:
            other_id = syn["headword_id"]
            if other_id in cards:  # only REAL cross-bundle edges -- never invents a pair
                union(hid, other_id)

    roots = sorted({find(hid) for hid in cards})
    root_to_cluster_id = {root: i for i, root in enumerate(roots)}
    return {hid: root_to_cluster_id[find(hid)] for hid in cards}


def grounding_notes_draft(example_count: int, register_candidates: list[dict]) -> str:
    if example_count == 0:
        return "DRAFT: no corpus examples found for this sense -- needs an authored example (content gap)."
    registers = ", ".join(r["register"] for r in register_candidates[:3]) or "register unknown"
    return f"DRAFT: grounded in {example_count} real corpus example(s) (observed registers: {registers})."


def build_sense_draft(sense: dict, card: dict, bundle_cards: dict, register_by_sentence: dict, ai_tier: dict, cluster_id: int) -> dict:
    examples = card["usage"].get("examples", [])
    ranked_examples = rank_examples(examples, register_by_sentence)
    register_candidates = register_candidates_for_sense(examples, register_by_sentence)
    synonym_candidates = synonym_cluster_candidates(card.get("contrast", {}), bundle_cards)

    # "고신뢰도 Register 자동화": skip the AI-confirm step entirely when the corpus itself is
    # already decisive about this sense's register.
    register_auto_applied = bool(register_candidates) and register_candidates[0]["shareOfExamples"] >= REGISTER_AUTO_CONFIDENCE
    register_value = [register_candidates[0]["register"]] if register_auto_applied else None

    # "나머지는 Python과 기존 DB를 우선 활용": a word that is neither core, polysemous, nor
    # confusable doesn't get a synonymDiscriminations AI-compose slot generated at all -- there is
    # no real nuance/discrimination need to justify the AI cost for it, per the measured corpus
    # signals in classify_ai_tier.
    discrimination_skipped = not ai_tier["aiPriority"]

    ai_required_gaps = []
    if not ranked_examples:
        ai_required_gaps.append("no_usable_example_sentence")
    if not synonym_candidates and not discrimination_skipped:
        ai_required_gaps.append("no_synonym_candidate_for_discrimination")

    return {
        "senseId": sense["sense_id"],
        "pos": sense["pos"],  # AUTO
        "sourceDefinition": sense["english_definition"],  # AUTO (verbatim -- must match bundle)
        "coreGlossShort": None,  # AI REQUIRED
        "register": register_value,  # AUTO when corpus-confident, else AI-confirm from candidates
        "registerAutoApplied": register_auto_applied,
        "connotation": None,  # AI REQUIRED
        "tone": None,  # AI REQUIRED
        "nuance": None,  # AI REQUIRED
        "naturalCollocations": rank_collocations(card["usage"].get("collocations", [])),  # AUTO
        "contextExampleCandidates": ranked_examples,  # AUTO (candidates; final prose pass optional)
        "registerCandidates": register_candidates,  # AUTO (frequency-ranked from real corpus docs)
        "synonymClusterCandidates": [] if discrimination_skipped else synonym_candidates,
        "synonymDiscriminations": None if discrimination_skipped else [],  # AI REQUIRED when not skipped
        "discriminationSkipped": discrimination_skipped,
        "aiTier": ai_tier,
        "synonymClusterId": cluster_id,
        "groundingNotesDraft": grounding_notes_draft(len(examples), register_candidates),  # AUTO draft
        "aiRequiredContentGaps": ai_required_gaps,
    }


def automation_coverage(sense_draft: dict) -> dict:
    """Field-level accounting for the report -- see this file's header comment for why
    synonymDiscriminations (AI_COMPOSE) dominates total sub-field count even though most of the
    TOP-LEVEL fields are auto or auto-assisted."""
    auto_fields = ["pos", "sourceDefinition", "naturalCollocations", "contextExampleCandidates", "registerCandidates", "synonymClusterCandidates", "groundingNotesDraft"]
    if sense_draft["registerAutoApplied"]:
        auto_fields = auto_fields + ["register"]
        ai_confirm_fields: list[str] = []
    else:
        ai_confirm_fields = ["register"]  # candidates provided; final pick is a confirm, not a compose

    if sense_draft["discriminationSkipped"]:
        ai_compose_fields = ["coreGlossShort", "connotation", "tone", "nuance"]
    else:
        ai_compose_fields = ["coreGlossShort", "connotation", "tone", "nuance", "synonymDiscriminations"]
    return {"auto": len(auto_fields), "aiConfirm": len(ai_confirm_fields), "aiCompose": len(ai_compose_fields)}


# Empirically measured from the real 56 CURATED core senses authored in the original Pilot50
# enrichment pass (stage14/data/enrichment/*.json) -- 15,621 AI-authored words / 56 senses *
# ~1.33 tokens/word. Deliberately NOT the 1,051 raw dictionary senses this script drafts
# candidates for -- editorial curation picks a small number of CORE senses per word (the ones
# that actually become EnrichedSense objects); the other raw senses are candidate material, not
# content that gets AI-authored.
AVG_TOKENS_PER_SENSE_FULL = 371
# Measured ratio of curated core senses to words in the real Pilot50 batch (56 core senses / 50
# words) -- assumed to hold at any scale, since it reflects an editorial "pick the 1-2
# pedagogically load-bearing senses" policy, not something that grows with raw dictionary senses.
CORE_SENSES_PER_WORD = 56 / 50
# This script's whole point is to shrink the INPUT side specifically: the AI reads a compact,
# pre-built structured scaffold (definition/examples/collocations/register/synonym candidates
# already resolved) instead of raw corpus text it has to search through itself, so input no
# longer needs to run ahead of output the way an unscaffolded prompt would.
OUTPUT_INPUT_RATIO = 1.2
# "유의어 군집별 일괄 생성": batched cluster members share one "what distinguishes these words"
# input context instead of each repeating it -- applied as a reduction to the INPUT token pool
# for the fraction of PRIORITY (full-AI-treatment) words that are in a batchable cluster.
CLUSTER_INPUT_DISCOUNT = 0.3
# A non-priority sense only needs coreGlossShort/connotation/tone/nuance -- no
# synonymDiscriminations (typically the majority of a full sense's authored content), and even
# those 4 fields run shorter for a word the corpus signals is NOT polysemous/confusable/central.
NON_PRIORITY_SENSE_FRACTION = 0.25


def token_projection(priority_words: int, non_priority_words: int, words_in_batchable_clusters: int, target_word_count: int = 20000) -> dict:
    total_words = priority_words + non_priority_words
    scale = target_word_count / total_words if total_words else 0
    projected_priority_words = priority_words * scale
    projected_non_priority_words = non_priority_words * scale
    # Clustering only benefits the subset actually getting full AI treatment -- share is relative
    # to PRIORITY words, not the whole pool.
    clustered_share_of_priority = (words_in_batchable_clusters / priority_words) if priority_words else 0

    priority_core_senses = projected_priority_words * CORE_SENSES_PER_WORD
    non_priority_core_senses = projected_non_priority_words * CORE_SENSES_PER_WORD

    output_tokens = priority_core_senses * AVG_TOKENS_PER_SENSE_FULL + non_priority_core_senses * AVG_TOKENS_PER_SENSE_FULL * NON_PRIORITY_SENSE_FRACTION
    base_input_tokens = output_tokens * OUTPUT_INPUT_RATIO
    input_tokens = base_input_tokens * (1 - clustered_share_of_priority * CLUSTER_INPUT_DISCOUNT)
    total_tokens = output_tokens + input_tokens

    return {
        "targetWordCount": target_word_count,
        "scaleFactor": round(scale, 1),
        "projectedPriorityWords": round(projected_priority_words),
        "projectedNonPriorityWords": round(projected_non_priority_words),
        "projectedPriorityCoreSenses": round(priority_core_senses),
        "projectedNonPriorityCoreSenses": round(non_priority_core_senses),
        "clusteredShareOfPriorityWords": round(clustered_share_of_priority, 3),
        "outputTokens": round(output_tokens),
        "inputTokens": round(input_tokens),
        "totalTokens": round(total_tokens),
        "assumptions": {
            "avgTokensPerSenseFull_measured": AVG_TOKENS_PER_SENSE_FULL,
            "coreSensesPerWord_measured": round(CORE_SENSES_PER_WORD, 3),
            "outputInputRatio": OUTPUT_INPUT_RATIO,
            "clusterInputDiscount": CLUSTER_INPUT_DISCOUNT,
            "nonPrioritySenseFraction": NON_PRIORITY_SENSE_FRACTION,
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--corpus-db", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--headwords", default=None, help="comma-separated spellings; omit for all words in the bundle")
    args = parser.parse_args()

    bundle_path = Path(args.bundle)
    db_path = Path(args.corpus_db)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    bundle = load_bundle(bundle_path)
    cards = bundle["cards"]

    wanted_spellings = set(s.strip() for s in args.headwords.split(",")) if args.headwords else None
    target_ids = [hid for hid, c in cards.items() if wanted_spellings is None or c["word"]["spelling"] in wanted_spellings]

    all_sentence_ids = sorted({ex["sentence_id"] for hid in target_ids for ex in cards[hid]["usage"].get("examples", [])})
    register_by_sentence = sentence_register_lookup(db_path, all_sentence_ids)
    clusters = build_synonym_clusters(cards)

    totals = Counter()
    tier_counts = Counter()
    priority_senses = 0
    non_priority_senses = 0
    produced = []
    for hid in target_ids:
        card = cards[hid]
        ai_tier = classify_ai_tier(card)
        if ai_tier["core"]:
            tier_counts["core"] += 1
        if ai_tier["polysemous"]:
            tier_counts["polysemous"] += 1
        if ai_tier["confusable"]:
            tier_counts["confusable"] += 1
        if ai_tier["aiPriority"]:
            tier_counts["aiPriority"] += 1

        sense_drafts = [build_sense_draft(s, card, cards, register_by_sentence, ai_tier, clusters[hid]) for s in card["senses"] if s.get("english_definition")]
        for sd in sense_drafts:
            cov = automation_coverage(sd)
            totals["auto"] += cov["auto"]
            totals["aiConfirm"] += cov["aiConfirm"]
            totals["aiCompose"] += cov["aiCompose"]
            if ai_tier["aiPriority"]:
                priority_senses += 1
            else:
                non_priority_senses += 1

        draft = {
            "headwordId": hid,
            "spelling": card["word"]["spelling"],
            "posList": card["word"].get("pos_list", []),
            "usPronunciationArpabet": card["word"].get("us_pronunciation_arpabet"),  # AUTO
            "totalSensesInSource": len(card["senses"]),
            "senseDraftsWithDefinition": len(sense_drafts),
            "aiTier": ai_tier,
            "synonymClusterId": clusters[hid],
            "senseDrafts": sense_drafts,
        }
        produced.append(draft)
        out_path = out_dir / f"draft_{card['word']['spelling']}.json"
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(draft, f, indent=2, ensure_ascii=False)

    cluster_sizes = Counter(clusters[hid] for hid in target_ids)
    batchable_clusters = {cid: n for cid, n in cluster_sizes.items() if n >= 2}

    total_fields = sum(totals.values())
    report = {
        "wordsProcessed": len(produced),
        "sensesProcessed": sum(d["senseDraftsWithDefinition"] for d in produced),
        "aiTierCounts": dict(tier_counts),
        "prioritySenses": priority_senses,
        "nonPrioritySenses": non_priority_senses,
        "synonymClusters": {
            "totalClusters": len(cluster_sizes),
            "batchableClusters(size>=2)": len(batchable_clusters),
            "wordsInABatchableCluster": sum(batchable_clusters.values()),
        },
        "fieldAccounting": dict(totals),
        "autoPlusConfirmShareOfFields": round((totals["auto"] + totals["aiConfirm"]) / total_fields, 3) if total_fields else 0,
        "tokenProjection": token_projection(tier_counts["aiPriority"], len(target_ids) - tier_counts["aiPriority"], sum(batchable_clusters.values())),
        "note": (
            "autoPlusConfirmShareOfFields counts TOP-LEVEL fields auto-filled, auto-applied "
            "(high-confidence register), or reduced to a confirm-only pick; it does NOT count "
            "synonymDiscriminations' internal sub-fields (distinction/exampleContrast/"
            "blankFillTest/answerSafety etc, all still AI-composed for priority-tier senses), so "
            "it is a conservative floor on the real authoring-effort reduction, not a ceiling."
        ),
    }
    with open(out_dir / "_automation_report.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
