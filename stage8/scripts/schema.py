"""Stage 8 own lightweight DB. Stage5B/5C/6/6B/7/7B are only ever opened read-only via ATTACH."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS embedding_cache_v2 (
  source_type TEXT NOT NULL CHECK (source_type IN ('sense', 'context', 'aggregate')),
  ref_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  vector_blob BLOB NOT NULL,
  PRIMARY KEY (source_type, ref_id, model_version)
);

CREATE TABLE IF NOT EXISTS semantic_relations (
  id TEXT PRIMARY KEY,
  source_headword_id TEXT NOT NULL,
  target_headword_id TEXT NOT NULL,
  source_sense_id TEXT,
  target_sense_id TEXT,
  source_pos TEXT,
  target_pos TEXT,
  relation_type TEXT NOT NULL,
  similarity_score REAL,
  evidence TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('wordnet_direct', 'kaikki_direct', 'embedding_estimated')),
  confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low', 'embedding_estimated')),
  validation_status TEXT NOT NULL CHECK (validation_status IN
    ('direct_relation', 'candidate_relation', 'review_required'))
);
CREATE INDEX IF NOT EXISTS idx_sr_source ON semantic_relations(source_headword_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_sr_target ON semantic_relations(target_headword_id);

CREATE TABLE IF NOT EXISTS spelling_confusion (
  id TEXT PRIMARY KEY,
  headword_id_a TEXT NOT NULL, headword_id_b TEXT NOT NULL,
  spelling_a TEXT NOT NULL, spelling_b TEXT NOT NULL,
  levenshtein INTEGER NOT NULL, damerau_levenshtein INTEGER NOT NULL,
  normalized_distance REAL NOT NULL, ngram_jaccard REAL NOT NULL,
  common_prefix_len INTEGER NOT NULL, common_suffix_len INTEGER NOT NULL,
  length_diff INTEGER NOT NULL, is_pure_inflection_pair INTEGER NOT NULL,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spell_a ON spelling_confusion(headword_id_a);
CREATE UNIQUE INDEX IF NOT EXISTS uq_spell_pair ON spelling_confusion(headword_id_a, headword_id_b);

CREATE TABLE IF NOT EXISTS pronunciation_confusion (
  id TEXT PRIMARY KEY,
  headword_id_a TEXT NOT NULL, headword_id_b TEXT NOT NULL,
  spelling_a TEXT NOT NULL, spelling_b TEXT NOT NULL,
  phonemes_a TEXT NOT NULL, phonemes_b TEXT NOT NULL,
  phoneme_edit_distance INTEGER NOT NULL,
  syllable_count_a INTEGER NOT NULL, syllable_count_b INTEGER NOT NULL,
  stress_pattern_a TEXT NOT NULL, stress_pattern_b TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('identical', 'similar')),
  basis TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pron_pair ON pronunciation_confusion(headword_id_a, headword_id_b);

CREATE TABLE IF NOT EXISTS grammar_collocation_compare (
  id TEXT PRIMARY KEY,
  headword_id_a TEXT NOT NULL, headword_id_b TEXT NOT NULL,
  spelling_a TEXT NOT NULL, spelling_b TEXT NOT NULL,
  feature TEXT NOT NULL,
  value_a TEXT, value_b TEXT,
  basis TEXT NOT NULL,
  corpus_observed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gcc_pair ON grammar_collocation_compare(headword_id_a, headword_id_b);

CREATE TABLE IF NOT EXISTS distractors (
  id TEXT PRIMARY KEY,
  target_headword_id TEXT NOT NULL, target_sense_id TEXT,
  candidate_headword_id TEXT NOT NULL, candidate_sense_id TEXT,
  source_relation_id TEXT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('semantic', 'spelling', 'pronunciation', 'grammar')),
  pos_match INTEGER, inflection_match INTEGER, grammatical_fitness TEXT,
  semantic_fitness TEXT, collocation_fitness TEXT, multiple_answer_risk TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('related_word', 'confusion_candidate', 'distractor_candidate', 'validated_distractor',
     'ambiguous_answer', 'rejected_distractor')),
  basis TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_distractor_target ON distractors(target_headword_id, status);

CREATE TABLE IF NOT EXISTS question_candidates (
  id TEXT PRIMARY KEY,
  question_type TEXT NOT NULL,
  target_headword_id TEXT NOT NULL, target_sense_id TEXT,
  source_shard TEXT, sentence_id TEXT, token_index INTEGER,
  distractor_ids_json TEXT NOT NULL,
  structure_json TEXT NOT NULL,
  phase TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qc_type ON question_candidates(question_type, phase);

CREATE TABLE IF NOT EXISTS personal_confusion_graph (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  studied_headword_id TEXT NOT NULL,
  wrong_answer_headword_id TEXT NOT NULL,
  question_type TEXT NOT NULL,
  confusion_direction TEXT NOT NULL CHECK (confusion_direction IN ('a_confused_as_b', 'b_confused_as_a')),
  wrong_count INTEGER NOT NULL DEFAULT 0,
  last_confused_at TEXT,
  correct_repeat_count INTEGER NOT NULL DEFAULT 0,
  confusion_strength REAL NOT NULL DEFAULT 0.0
);
CREATE INDEX IF NOT EXISTS idx_pcg_user ON personal_confusion_graph(user_id, studied_headword_id);

CREATE TABLE IF NOT EXISTS ai_enrichment_queue (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stage7b_residual_warnings (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  warning TEXT NOT NULL,
  original_category_unchanged TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_log (
  id TEXT PRIMARY KEY, phase TEXT NOT NULL, step TEXT NOT NULL, started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL, elapsed_sec REAL NOT NULL, notes TEXT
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
    out = Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite'
    out.parent.mkdir(parents=True, exist_ok=True)
    con = init_db(out)
    print('created tables:', [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")])
    con.close()
