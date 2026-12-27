"""Stage 5C step 1: foundation-vocabulary basis (policy C union D) and a corrected
independent-meaning check for inflected surface forms.

Two concrete Stage 5B bugs fixed here (see stage5c/README.md section 2/4 for full detail,
confirmed empirically against the live Stage 5B database before writing this code):

(1) Stage 5B's 'has_any_direct_general' only checked whether a direct WordNet/Kaikki ENTRY
    existed for a spelling, not whether any of its SENSES was a real definition rather than a
    'form-of'/'alt-of' cross-reference. Result: 'cats' and 'walked' -- which have zero WordNet
    senses and Kaikki entries that are 100% form-of stubs ("plural of cat", "past of walk") --
    were wrongly tagged '독립_의미가_있는_활용형' and preserved as general vocabulary. Fixed by
    requiring at least one sense with is_form_of_reference=0 (Kaikki) or any direct WordNet
    sense at all (WordNet senses are never form-of stubs by construction).

(2) Stage 4's own inflection detection only matched the suffix regex (ing|s|es|ed), so
    comparative/superlative '-er'/'-est' forms (slower, quicker, biggest...) were never flagged
    as inflections at all and sailed through as ordinary headwords. Fixed by ALSO checking
    Kaikki's own kaikki_forms table (grammatical tags: plural/past/participle/present/
    third-person/comparative/superlative/singular) as a second, independent inflection-evidence
    source alongside Stage 4's form_links.
"""
import json
from datetime import datetime, timezone

RULE_VERSION = 'stage5c-v1'
GRAMMATICAL_FORM_TAGS = {'plural', 'past', 'participle', 'present', 'third-person',
                          'comparative', 'superlative', 'singular', 'gerund'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS foundation_basis (
  headword_id TEXT PRIMARY KEY,
  meets_coca_top3000 INTEGER NOT NULL, coca_rank INTEGER,
  meets_ngsl_core INTEGER NOT NULL, ngsl_source TEXT,
  is_foundation INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inflection_v2 (
  headword_id TEXT PRIMARY KEY,
  is_inflected_surface_form INTEGER NOT NULL,
  base_headword_id TEXT, base_spelling TEXT, inflection_kinds_json TEXT,
  evidence_source TEXT,
  has_independent_sense INTEGER NOT NULL, independent_sense_basis TEXT
);
CREATE TABLE IF NOT EXISTS sense_basic_advanced (
  sense_ref TEXT PRIMARY KEY, headword_id TEXT NOT NULL,
  sense_source TEXT NOT NULL CHECK (sense_source IN ('wordnet', 'kaikki')),
  is_advanced_signal INTEGER NOT NULL, basis TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sense_basic_advanced_headword ON sense_basic_advanced(headword_id);
"""


def build(con, report):
    con.executescript(SCHEMA)
    now = datetime.now(timezone.utc).isoformat()

    # ---- foundation_basis: policy C (COCA-top3000 lemma) UNION policy D (NGSL core) ----
    coca = dict(con.execute(
        "SELECT headword_id, rank_used FROM s5b.policy_threshold_results "
        "WHERE policy='C_top3000' AND meets_threshold=1"))
    ngsl_rows = con.execute(
        "SELECT headword_id, basis FROM s5b.policy_threshold_results "
        "WHERE policy='D_ngsl_core' AND meets_threshold=1").fetchall()
    ngsl = {hid: basis for hid, basis in ngsl_rows}
    all_hw = [r[0] for r in con.execute('SELECT id FROM s5b.stage4_headwords')]

    rows = []
    for hid in all_hw:
        in_coca = hid in coca
        in_ngsl = hid in ngsl
        rows.append((hid, int(in_coca), coca.get(hid), int(in_ngsl), ngsl.get(hid),
                      int(in_coca or in_ngsl)))
    con.executemany('INSERT OR IGNORE INTO foundation_basis VALUES (?,?,?,?,?,?)', rows)
    con.commit()
    report['foundation_basis'] = {
        'meets_coca_top3000': sum(r[1] for r in rows), 'meets_ngsl_core': sum(r[3] for r in rows),
        'union_is_foundation': sum(r[5] for r in rows),
    }

    # ---- inflection_v2 ----
    spelling_by_id = dict(con.execute('SELECT id, spelling FROM s5b.stage4_headwords'))
    id_by_spelling = {v: k for k, v in spelling_by_id.items()}
    stage4_inflected = dict(con.execute(
        "SELECT headword_id, 1 FROM s5b.stage5a_vocabulary_tags_reference WHERE tag='활용형'"))
    # Stage4's own base-form link lives in Stage5B's wordnet_bridge_matches_v2 evidence_json
    # and (more directly) in the form_links table mirrored into Stage5A; we read the cleanest
    # available base-spelling link from Stage5B's bridge evidence when present.
    base_from_bridge = {}
    for hid, evidence_json in con.execute(
            "SELECT headword_id, evidence_json FROM s5b.wordnet_bridge_matches_v2"):
        ev = json.loads(evidence_json)
        if ev.get('base_spelling'):
            base_from_bridge.setdefault(hid, ev['base_spelling'])

    kaikki_form_bases = {}  # form spelling -> list of (base_spelling, tag)
    for entry_word, form, tags_json in con.execute(
            "SELECT e.word, f.form, f.tags_json FROM s5b.kaikki_forms f "
            "JOIN s5b.kaikki_entries e ON e.id = f.kaikki_entry_id WHERE e.pos != 'name'"):
        tags = set(json.loads(tags_json))
        grammatical = tags & GRAMMATICAL_FORM_TAGS
        if grammatical and form != entry_word:
            kaikki_form_bases.setdefault(form, []).append((entry_word, sorted(grammatical)))

    wn_direct_count = dict(con.execute(
        "SELECT headword_id, COUNT(*) FROM s5b.headword_dictionary_senses_v2 "
        "WHERE register_tags_suppressed=0 GROUP BY headword_id"))
    kaikki_real_sense_count = {}
    for hid, is_form_of in con.execute(
            "SELECT hm.headword_id, ks.is_form_of_reference FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id=hm.kaikki_entry_id "
            "JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id=e.id "
            "WHERE hm.match_method='exact_word' AND e.pos != 'name'"):
        kaikki_real_sense_count.setdefault(hid, [0, 0])
        kaikki_real_sense_count[hid][1 if is_form_of else 0] += 1

    rows = []
    for hid, spelling in spelling_by_id.items():
        kinds = []
        base_spelling, evidence_source = None, None
        if hid in stage4_inflected:
            kinds.append('stage4_form_links')
            base_spelling = base_from_bridge.get(hid)
            evidence_source = 'stage4_form_links'
        if spelling in kaikki_form_bases:
            for b, tags in kaikki_form_bases[spelling]:
                kinds.extend(tags)
                if base_spelling is None:
                    base_spelling = b
                evidence_source = (evidence_source + '+kaikki_forms') if evidence_source else 'kaikki_forms'
        is_inflected = bool(kinds)

        real_kaikki, formof_kaikki = kaikki_real_sense_count.get(hid, [0, 0])
        wn_real = wn_direct_count.get(hid, 0)
        has_independent = (wn_real > 0) or (real_kaikki > 0)
        if is_inflected:
            basis = (f'WordNet 직접 의미 {wn_real}개, Kaikki 비-form-of 의미 {real_kaikki}개 '
                      f'(form-of 전용 {formof_kaikki}개 별도)')
        else:
            basis = '활용형 증거 없음(독립 표제어로 간주)'

        base_hid = id_by_spelling.get(base_spelling) if base_spelling else None
        rows.append((hid, int(is_inflected), base_hid, base_spelling,
                      json.dumps(sorted(set(kinds)), ensure_ascii=False), evidence_source,
                      int(has_independent), basis))
    con.executemany('INSERT OR IGNORE INTO inflection_v2 VALUES (?,?,?,?,?,?,?,?)', rows)
    con.commit()

    bug_fixed_count = sum(1 for hid, is_infl, *_r, has_ind, _b in rows if is_infl and not has_ind)
    report['inflection_v2'] = {
        'is_inflected_total': sum(r[1] for r in rows),
        'inflected_with_independent_sense': sum(1 for r in rows if r[1] and r[6]),
        'inflected_without_independent_sense': bug_fixed_count,
        'kaikki_forms_only_additional_detections': sum(
            1 for r in rows if r[1] and r[5] and 'stage4' not in r[5]),
    }

    # ---- sense_basic_advanced: only computed for foundation headwords ----
    foundation_ids = {hid for hid, in con.execute(
        'SELECT headword_id FROM foundation_basis WHERE is_foundation=1')}
    sba_rows = []
    for hid, sense_id, definition in con.execute(
            "SELECT headword_id, id, definition FROM s5b.headword_dictionary_senses_v2 "
            "WHERE register_tags_suppressed=0"):
        if hid not in foundation_ids:
            continue
        sba_rows.append((f'wn::{sense_id}', hid, 'wordnet', 0,
                          'WordNet 의미는 topics 필드가 없어 전문분야 신호를 직접 판단할 수 없음 (일반 의미로 간주)'))
    for hid, eid in con.execute(
            "SELECT headword_id, kaikki_entry_id FROM s5b.headword_kaikki_matches "
            "WHERE match_method='exact_word'"):
        if hid not in foundation_ids:
            continue
        for sid, topics_json, is_form_of in con.execute(
                "SELECT id, topics_json, is_form_of_reference FROM s5b.kaikki_senses WHERE kaikki_entry_id=?",
                (eid,)):
            if is_form_of:
                continue
            topics = json.loads(topics_json)
            is_advanced = bool(topics)
            basis = f'Kaikki topics={topics}' if topics else 'Kaikki topics 없음(일반 의미로 간주)'
            sba_rows.append((f'kaikki::{sid}', hid, 'kaikki', int(is_advanced), basis))
    con.executemany('INSERT OR IGNORE INTO sense_basic_advanced VALUES (?,?,?,?,?)', sba_rows)
    con.commit()
    report['sense_basic_advanced'] = {
        'rows': len(sba_rows), 'advanced_signal_senses': sum(1 for r in sba_rows if r[3]),
        'foundation_headwords_considered': len(foundation_ids),
    }
