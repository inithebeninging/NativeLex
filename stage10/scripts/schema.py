"""Stage 7 own lightweight result DB. Never stores full sentence text redundantly -- every
candidate/example row references (source_shard, sentence_id) back into Stage6/6B and the
original text is fetched on demand via unified_corpus.iter_sentence_text. Embedding vectors are
cached ONLY for sentences actually scored (Pilot/Beta), never precomputed for the full corpus.
"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS example_candidates (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('pilot_50','beta_600','core_coverage_only','beta_600_gap_fill')),
  source_shard TEXT NOT NULL CHECK (source_shard IN ('s6','s6b')),
  sentence_id TEXT NOT NULL,
  token_index INTEGER NOT NULL,
  original_surface TEXT NOT NULL,
  lemma TEXT NOT NULL,
  pos TEXT NOT NULL,
  matching_method TEXT NOT NULL,
  confidence TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'auto_ok',
  candidate_sense_ids_json TEXT,
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  acquisition_mode TEXT,
  source_id TEXT,
  distribution_status TEXT
);
CREATE INDEX IF NOT EXISTS idx_cand_headword ON example_candidates(headword_id, phase);
CREATE INDEX IF NOT EXISTS idx_cand_sentence ON example_candidates(source_shard, sentence_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cand_occ ON example_candidates(headword_id, source_shard, sentence_id, token_index);

CREATE TABLE IF NOT EXISTS example_scores (
  candidate_id TEXT PRIMARY KEY REFERENCES example_candidates(id),
  target_word_clarity REAL NOT NULL,
  sentence_completeness REAL NOT NULL,
  difficulty_appropriateness REAL NOT NULL,
  collocation_value REAL NOT NULL,
  context_independence REAL NOT NULL,
  modern_english_fit REAL NOT NULL,
  sentence_length REAL NOT NULL,
  total_score REAL NOT NULL,
  estimated_fields_json TEXT NOT NULL,
  basis_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sense_disambiguation (
  candidate_id TEXT PRIMARY KEY REFERENCES example_candidates(id),
  baseline_sense_id TEXT,
  baseline_score REAL,
  baseline_runner_up_sense_id TEXT,
  baseline_runner_up_score REAL,
  enhanced_sense_id TEXT,
  enhanced_similarity REAL,
  enhanced_runner_up_sense_id TEXT,
  enhanced_runner_up_similarity REAL,
  enhanced_margin REAL,
  pos_agreement INTEGER,
  final_sense_id TEXT,
  final_status TEXT NOT NULL CHECK (final_status IN
    ('confirmed','sense_candidates','review_required','no_sense_inventory')),
  tier_used TEXT NOT NULL CHECK (tier_used IN ('baseline_only','baseline_and_enhanced'))
);

CREATE TABLE IF NOT EXISTS dedup_log (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  kept_candidate_id TEXT NOT NULL,
  dropped_candidate_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN
    ('exact_content_hash','normalized_casefold_hash','ngram_jaccard','embedding_cosine')),
  similarity_value REAL
);

CREATE TABLE IF NOT EXISTS selected_examples (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  mmr_lambda REAL NOT NULL,
  rank INTEGER NOT NULL,
  candidate_id TEXT NOT NULL REFERENCES example_candidates(id),
  mmr_score REAL NOT NULL,
  quality_component REAL NOT NULL,
  diversity_penalty_component REAL NOT NULL,
  diversity_dims_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sel_headword ON selected_examples(headword_id, phase, mmr_lambda);

CREATE TABLE IF NOT EXISTS collocations (
  id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  headword_id TEXT NOT NULL,
  pattern_type TEXT NOT NULL,
  head_lemma TEXT NOT NULL,
  dependent_lemma TEXT NOT NULL,
  grammatical_relation TEXT NOT NULL,
  base_form TEXT NOT NULL,
  surface_forms_json TEXT NOT NULL,
  min_occurrence_threshold INTEGER NOT NULL,
  general_population_occurrence_count INTEGER NOT NULL,
  general_population_sentence_count INTEGER NOT NULL,
  general_population_document_count INTEGER NOT NULL,
  discovery_only_occurrence_count INTEGER NOT NULL,
  source_distribution_json TEXT NOT NULL,
  register_distribution_json TEXT NOT NULL,
  pmi REAL,
  logdice REAL,
  low_frequency_pmi_risk_flag INTEGER NOT NULL,
  representative_shard TEXT,
  representative_sentence_id TEXT,
  confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  review_status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_colloc_headword ON collocations(headword_id, min_occurrence_threshold);

CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  phrase TEXT NOT NULL,
  ngram_size INTEGER NOT NULL,
  pattern_type TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('kaikki_pool_candidate','auto_discovered_ngram')),
  kaikki_multiword_entry_id TEXT,
  linked_headword_ids_json TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL,
  sentence_count INTEGER NOT NULL,
  confirmed INTEGER NOT NULL,
  min_occurrence_for_confirmation INTEGER NOT NULL,
  slot_substitution_json TEXT,
  representative_shard TEXT,
  representative_sentence_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_chunk_phrase ON chunks(phrase);

CREATE TABLE IF NOT EXISTS question_prep (
  id TEXT PRIMARY KEY,
  selected_example_id TEXT NOT NULL REFERENCES selected_examples(id),
  token_index INTEGER NOT NULL,
  original_char_start INTEGER NOT NULL,
  original_char_end INTEGER NOT NULL,
  normalized_char_start INTEGER,
  normalized_char_end INTEGER,
  inflection_kind TEXT,
  pos TEXT NOT NULL,
  sense_candidate_ids_json TEXT,
  collocation_span_json TEXT,
  chunk_span_json TEXT,
  multi_span_json TEXT,
  alternative_answer_possible INTEGER NOT NULL DEFAULT 1,
  supported_blank_types_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS embedding_cache (
  source_shard TEXT NOT NULL,
  sentence_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  vector_blob BLOB NOT NULL,
  PRIMARY KEY (source_shard, sentence_id, model_version)
);

CREATE TABLE IF NOT EXISTS run_log (
  id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  step TEXT NOT NULL,
  word_count INTEGER,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  elapsed_sec REAL NOT NULL,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS core_coverage_stats (
  headword_id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  total_occurrences INTEGER NOT NULL,
  exact_occurrences INTEGER NOT NULL,
  distinct_sentences INTEGER NOT NULL,
  has_any_candidate INTEGER NOT NULL
);
"""


def init_db(path):
    import sqlite3
    con = sqlite3.connect(path)
    con.executescript(SCHEMA)
    con.commit()
    return con


if __name__ == '__main__':
    from pathlib import Path
    out = Path(__file__).resolve().parent.parent / 'output' / 'stage7.sqlite'
    out.parent.mkdir(parents=True, exist_ok=True)
    con = init_db(out)
    tables = [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    print('created tables:', tables)
    con.close()
