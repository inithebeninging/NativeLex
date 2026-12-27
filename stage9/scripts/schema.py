"""Stage 9 own lightweight DB. Stage5B/5C/6/6B/7/7B/8 are only ever opened read-only via ATTACH."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS explanations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('shared', 'sense_level', 'relation_level')),
  explanation_type TEXT NOT NULL,
  ref_headword_a TEXT NOT NULL,
  ref_headword_b TEXT,
  ref_sense_id TEXT,
  directional INTEGER NOT NULL,
  text TEXT NOT NULL,
  basis TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expl_pair ON explanations(ref_headword_a, ref_headword_b);
CREATE INDEX IF NOT EXISTS idx_expl_type ON explanations(explanation_type);

CREATE TABLE IF NOT EXISTS editorial_tasks (
  id TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  task_kind TEXT NOT NULL CHECK (task_kind IN
    ('기존사전정보로_해결가능', '규칙기반_설명가능', '관계별_설명_재사용가능',
     '동일의미설명_중복', '동일혼동관계설명_중복', '복수정답_검수필요',
     '실제뉘앙스_편집필요', '추가근거_필요')),
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  headword_id TEXT,
  description TEXT NOT NULL,
  resolved_by TEXT,
  resolution_explanation_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('resolved_by_rule', 'resolved_by_dedup', 'needs_editorial'))
);
CREATE INDEX IF NOT EXISTS idx_et_kind ON editorial_tasks(task_kind, status);
CREATE INDEX IF NOT EXISTS idx_et_phase ON editorial_tasks(phase);

CREATE TABLE IF NOT EXISTS sense_status (
  headword_id TEXT NOT NULL,
  sense_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('dictionary_grounded', 'corpus_grounded', 'machine_inferred', 'editorial_verified',
     'review_required', 'unavailable')),
  basis TEXT NOT NULL,
  PRIMARY KEY (headword_id, sense_id)
);

CREATE TABLE IF NOT EXISTS cards (
  headword_id TEXT NOT NULL,
  spelling TEXT NOT NULL,
  phase TEXT NOT NULL,
  card_json TEXT NOT NULL,
  completeness_json TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  PRIMARY KEY (headword_id, phase)
);

CREATE TABLE IF NOT EXISTS selected_examples_public (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  rank INTEGER NOT NULL,
  source_shard TEXT NOT NULL,
  sentence_id TEXT NOT NULL,
  candidate_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('reused_stage7_public', 'rerun_mmr_public'))
);

CREATE TABLE IF NOT EXISTS ai_edit_requests (
  id TEXT PRIMARY KEY,
  unique_id TEXT NOT NULL,
  headword_id TEXT NOT NULL,
  pos TEXT,
  sense_id TEXT,
  dictionary_definition TEXT,
  related_examples_json TEXT NOT NULL,
  verified_collocations_json TEXT NOT NULL,
  comparison_words_json TEXT NOT NULL,
  exact_field_to_write TEXT NOT NULL,
  evidence_source TEXT NOT NULL,
  output_schema_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'imported', 'rejected'))
);

CREATE TABLE IF NOT EXISTS ai_edit_responses (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES ai_edit_requests(id),
  imported_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  validation_status TEXT NOT NULL CHECK (validation_status IN ('valid', 'rejected')),
  validation_errors_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spelling_ranked (
  headword_id_a TEXT NOT NULL,
  headword_id_b TEXT NOT NULL,
  combined_score REAL NOT NULL,
  ngram3_jaccard REAL,
  rank_note TEXT,
  PRIMARY KEY (headword_id_a, headword_id_b)
);

CREATE TABLE IF NOT EXISTS grammar_review_queue (
  id TEXT PRIMARY KEY,
  headword_id TEXT NOT NULL,
  pattern_type TEXT NOT NULL,
  reason TEXT NOT NULL,
  excluded_from_confirmed_explanation INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS storage_report (
  id TEXT PRIMARY KEY,
  item TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  note TEXT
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
    out = Path(__file__).resolve().parent.parent / 'output' / 'stage9.sqlite'
    out.parent.mkdir(parents=True, exist_ok=True)
    con = init_db(out)
    print('created tables:', [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")])
    con.close()
