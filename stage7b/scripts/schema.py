"""Stage 7B own lightweight correction DB. Stage5B/5C/6/6B/7 are only ever opened read-only via
ATTACH. Nothing here deletes or overwrites prior-stage data -- this DB stores ADDITIONAL judgment
layered on top, addressable back to the original headword_id/sense_ref."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS root_cause_findings (
  id TEXT PRIMARY KEY,
  root_cause_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('확인됨','추정')),
  affected_headword_id TEXT,
  evidence_json TEXT NOT NULL,
  found_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rcf_key ON root_cause_findings(root_cause_key);
CREATE INDEX IF NOT EXISTS idx_rcf_hw ON root_cause_findings(affected_headword_id);

CREATE TABLE IF NOT EXISTS corrected_independent_sense (
  headword_id TEXT PRIMARY KEY,
  wn_exact_lemma_count INTEGER NOT NULL,
  wn_exact_form_count_excluded INTEGER NOT NULL,
  kaikki_real_sense_count_v2 INTEGER NOT NULL,
  kaikki_grammatical_gloss_excluded_count INTEGER NOT NULL,
  has_independent_sense_v2 INTEGER NOT NULL,
  basis TEXT NOT NULL,
  changed_from_v1 INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS corrected_base_form (
  headword_id TEXT PRIMARY KEY,
  base_spelling_v1 TEXT,
  base_spelling_v2 TEXT,
  resolution_method TEXT NOT NULL,
  changed_from_v1 INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proper_noun_audit (
  headword_id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  namenet_candidate INTEGER NOT NULL,
  kaikki_pos_name_present INTEGER NOT NULL,
  has_non_name_general_sense INTEGER NOT NULL,
  corpus_propn_ratio REAL,
  corpus_total_occurrences INTEGER,
  is_tatoeba_placeholder_name INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('고유명사_단독','고유명사와_일반어휘_공존','일반어휘_고유명사신호없음')),
  basis TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS corrected_pool_assignment (
  headword_id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  category_v2 TEXT NOT NULL,
  prior_primary_pool TEXT,
  changed_from_v1 INTEGER NOT NULL,
  basis TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('rule_based','uncertain')),
  rule_version TEXT NOT NULL,
  assigned_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cpa_category ON corrected_pool_assignment(category_v2);

CREATE TABLE IF NOT EXISTS master_pool (
  headword_id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  category_v2 TEXT NOT NULL,
  included INTEGER NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS corpus_ready_pool (
  headword_id TEXT PRIMARY KEY,
  spelling TEXT NOT NULL,
  distinct_sentences INTEGER NOT NULL,
  exact_occurrences INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS priority_score_v2 (
  headword_id TEXT PRIMARY KEY,
  dictionary_sense_clarity REAL NOT NULL,
  modern_usage_evidence REAL NOT NULL,
  general_vocabulary_frequency REAL NOT NULL,
  source_document_diversity REAL NOT NULL,
  grammatical_register_diversity REAL NOT NULL,
  collocation_richness REAL NOT NULL,
  example_quality_available REAL NOT NULL,
  specialized_domain_penalty REAL NOT NULL,
  level_appropriateness REAL NOT NULL,
  total_score REAL NOT NULL,
  basis_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS beta600_v2 (
  rank INTEGER NOT NULL,
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  category_v2 TEXT NOT NULL,
  total_score REAL NOT NULL,
  selection_method TEXT NOT NULL CHECK (selection_method IN ('mechanical_top600', 'diversity_aware')),
  diversity_dims_json TEXT,
  PRIMARY KEY (headword_id, selection_method)
);

CREATE TABLE IF NOT EXISTS example_profile_selection (
  id TEXT PRIMARY KEY,
  profile TEXT NOT NULL CHECK (profile IN ('research', 'public_pre_filter', 'public_post_filter')),
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  rank INTEGER NOT NULL,
  candidate_id TEXT NOT NULL,
  distribution_status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sense_gold_review (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  stratum TEXT NOT NULL,
  source_shard TEXT NOT NULL,
  sentence_id TEXT NOT NULL,
  original_text TEXT NOT NULL,
  pos TEXT NOT NULL,
  baseline_sense_id TEXT,
  enhanced_sense_id TEXT,
  top_score REAL,
  runner_up_score REAL,
  margin REAL,
  human_correct_sense_id TEXT,
  human_notes TEXT,
  auto_status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collocation_quality_flags (
  id TEXT PRIMARY KEY,
  collocation_or_chunk TEXT NOT NULL CHECK (collocation_or_chunk IN ('collocation', 'chunk')),
  ref_id TEXT NOT NULL,
  phrase_or_pair TEXT NOT NULL,
  low_value_pattern TEXT,
  is_preserved_idiom INTEGER NOT NULL,
  final_status TEXT NOT NULL CHECK (final_status IN ('kept', 'flagged_low_value', 'rescued_idiom'))
);

CREATE TABLE IF NOT EXISTS run_log (
  id TEXT PRIMARY KEY, step TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
  elapsed_sec REAL NOT NULL, notes TEXT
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
    out = Path(__file__).resolve().parent.parent / 'output' / 'stage7b.sqlite'
    out.parent.mkdir(parents=True, exist_ok=True)
    con = init_db(out)
    print('created tables:', [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")])
    con.close()
