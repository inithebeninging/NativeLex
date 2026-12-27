"""Stage 6B shared schema -- a separate shard (corpus_expansion.sqlite), never merged into
Stage 6's own corpus.sqlite (which stays untouched, read-only). Queries that need both are run
via ATTACH across the two files."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS corpus_sources (
  source_id TEXT PRIMARY KEY, source_name TEXT NOT NULL, source_url TEXT,
  dataset_version TEXT, license TEXT NOT NULL,
  distribution_status TEXT NOT NULL CHECK (distribution_status IN
    ('allowed_with_conditions','blocked_pending_review','us_only_confirmed')),
  attribution TEXT NOT NULL, retrieved_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES corpus_sources(source_id),
  original_title TEXT, author TEXT, publication_date TEXT, author_death_year INTEGER,
  genre TEXT, register TEXT, dialect TEXT, document_locator TEXT NOT NULL,
  original_text_ref TEXT, is_continuous_document INTEGER NOT NULL DEFAULT 0,
  parent_book_id TEXT, chapter_index INTEGER
);
CREATE TABLE IF NOT EXISTS sentences (
  sentence_id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(document_id),
  original_text TEXT NOT NULL, normalized_text TEXT NOT NULL, offset_map_json TEXT NOT NULL,
  original_offset_start INTEGER, original_offset_end INTEGER,
  paragraph_index INTEGER, sentence_order INTEGER NOT NULL,
  token_count INTEGER, quality_flags TEXT, content_hash TEXT NOT NULL,
  acquisition_mode TEXT NOT NULL CHECK (acquisition_mode IN ('general_sample','targeted_acquisition','literary_full_pass'))
);
CREATE TABLE IF NOT EXISTS sentence_source_locations (
  id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, sentence_id TEXT NOT NULL,
  document_id TEXT NOT NULL, source_id TEXT NOT NULL, sentence_order INTEGER
);
CREATE TABLE IF NOT EXISTS book_full_text (
  id TEXT PRIMARY KEY, book_id TEXT NOT NULL, chapter_index INTEGER NOT NULL,
  chapter_title TEXT, full_text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sentences_document ON sentences(document_id);
CREATE INDEX IF NOT EXISTS idx_sentences_hash ON sentences(content_hash);
CREATE INDEX IF NOT EXISTS idx_sentences_mode ON sentences(acquisition_mode);
CREATE INDEX IF NOT EXISTS idx_ssl_hash ON sentence_source_locations(content_hash);
CREATE INDEX IF NOT EXISTS idx_book_full_text_book ON book_full_text(book_id);

CREATE TABLE IF NOT EXISTS token_analysis (
  id TEXT PRIMARY KEY, sentence_id TEXT NOT NULL, token_index INTEGER NOT NULL,
  surface_form TEXT NOT NULL, lemma TEXT NOT NULL, pos TEXT NOT NULL, tag TEXT NOT NULL,
  morph TEXT, dep TEXT NOT NULL, head_token_index INTEGER NOT NULL,
  char_start INTEGER NOT NULL, char_end INTEGER NOT NULL,
  is_entity INTEGER NOT NULL, entity_label TEXT, is_sentence_root INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS noun_chunks (
  id TEXT PRIMARY KEY, sentence_id TEXT NOT NULL, text TEXT NOT NULL,
  start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, root_token_index INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS processed_sentences (
  sentence_id TEXT PRIMARY KEY, token_count INTEGER NOT NULL, subsentence_count INTEGER NOT NULL,
  processed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_token_analysis_sentence ON token_analysis(sentence_id);
CREATE INDEX IF NOT EXISTS idx_noun_chunks_sentence ON noun_chunks(sentence_id);

CREATE TABLE IF NOT EXISTS word_occurrences (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, lexical_unit_candidate TEXT,
  sentence_id TEXT NOT NULL, token_index INTEGER NOT NULL,
  character_start INTEGER NOT NULL, character_end INTEGER NOT NULL,
  original_surface TEXT NOT NULL, lemma TEXT NOT NULL, pos TEXT NOT NULL,
  matching_method TEXT NOT NULL, confidence TEXT NOT NULL,
  named_entity_flag INTEGER NOT NULL, candidate_sense_ids_json TEXT,
  bridged_base_headword_id TEXT, review_status TEXT NOT NULL DEFAULT 'auto_ok'
);
CREATE INDEX IF NOT EXISTS idx_word_occ_headword ON word_occurrences(headword_id);
CREATE INDEX IF NOT EXISTS idx_word_occ_sentence ON word_occurrences(sentence_id);

CREATE TABLE IF NOT EXISTS pos_conflicts (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, sentence_id TEXT NOT NULL,
  token_index INTEGER NOT NULL, corpus_pos TEXT NOT NULL, known_dictionary_pos_json TEXT NOT NULL,
  conflict_category TEXT NOT NULL, basis TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quality_assessment (
  sentence_id TEXT PRIMARY KEY,
  token_count_category TEXT NOT NULL, has_html_or_garbled INTEGER NOT NULL,
  proper_noun_ratio REAL NOT NULL, excessive_proper_nouns INTEGER NOT NULL,
  special_char_ratio REAL NOT NULL, excessive_special_chars INTEGER NOT NULL,
  has_predicate INTEGER NOT NULL, suspected_language_mixing INTEGER NOT NULL,
  ends_with_terminal_punct INTEGER NOT NULL, self_contained INTEGER NOT NULL,
  pronoun_without_local_antecedent_ratio REAL,
  quality_pass INTEGER NOT NULL, flags_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lexical_era_flags (
  sentence_id TEXT PRIMARY KEY, archaic_word_count INTEGER NOT NULL, archaic_words_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS merge_candidate_pairs (
  id TEXT PRIMARY KEY, headword_id TEXT NOT NULL, wordnet_sense_id TEXT NOT NULL,
  kaikki_sense_id TEXT NOT NULL, similarity_basis TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0
);
"""


def init_db(con):
    con.executescript(SCHEMA)
