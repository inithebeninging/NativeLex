"""Core220 step 2: assembles Stage9-format cards for the 170 extension words and writes
data/core220_bundle.json (Pilot50's 50 cards unchanged + 170 new). Reuses Stage9's own
assemble_cards functions for word/sense level; usage comes from output/stage10_core220.sqlite
(core220_stage7.py), synonyms/antonyms from Stage8's WordNet direct-relation function run for
these words. Every upstream DB is opened read-only; only stage10/output and stage10/data are
written. No field is invented -- same rule as Stage9.

    python3 core220_cards.py
"""
import json
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
CORE_DB = HERE.parent / 'output' / 'stage10_core220.sqlite'
WORDLIST = HERE.parent / 'config' / 'core220_extension_wordlist.json'
PILOT_BUNDLE = HERE.parent / 'data' / 'pilot50_bundle.json'
OUT_BUNDLE = HERE.parent / 'data' / 'core220_bundle.json'
PHASE = 'core_220_ext'


def _load(name, path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


sys.path.insert(0, str(ROOT / 'stage9' / 'scripts'))
import connect as s9connect  # noqa: E402
import assemble_cards as s9cards  # noqa: E402
s8rel = None  # loaded lazily (stage8's connect.py shares the module name with stage9's)


def sense_status_rows(con, hids):
    """Stage9 sense_status.py logic, restricted to these words, with the disambiguation evidence
    taken from the core220 DB instead of stage7.sqlite."""
    gram = [re.compile(p, re.IGNORECASE) for p in json.loads(
        (ROOT / 'stage7b' / 'config' / 'vocabulary_quality_policy.json').read_text())['grammatical_function_gloss_patterns']]
    ph = ','.join('?' * len(hids))
    grounded = {(h, f'wn::{s}') for h, s in con.execute(
        f"SELECT headword_id, id FROM s5b.headword_dictionary_senses_v2 WHERE match_method='exact_lemma' "
        f"AND register_tags_suppressed=0 AND headword_id IN ({ph})", hids)}
    for h, s, gloss, form_of in con.execute(
            f"SELECT hm.headword_id, ks.id, ks.gloss, ks.is_form_of_reference FROM s5b.headword_kaikki_matches hm "
            f"JOIN s5b.kaikki_entries e ON e.id=hm.kaikki_entry_id JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id=e.id "
            f"WHERE hm.match_method='exact_word' AND e.pos != 'name' AND hm.headword_id IN ({ph})", hids):
        if form_of or (gloss and any(p.search(gloss.strip()) for p in gram)):
            continue
        grounded.add((h, f'kaikki::{s}'))
    disambig = {}
    for h, st in con.execute(
            "SELECT c.headword_id, sd.final_status FROM c220.sense_disambiguation sd "
            "JOIN c220.example_candidates c ON c.id = sd.candidate_id"):
        disambig.setdefault(h, []).append(st)
    rows = []
    for h, s in grounded:
        sts = disambig.get(h, [])
        if 'confirmed' in sts:
            status, basis = 'corpus_grounded', 'Stage7 sense_disambiguation final_status=confirmed 존재'
        elif 'sense_candidates' in sts:
            status, basis = 'machine_inferred', 'Stage7 baseline+enhanced 합의했으나 margin/POS 조건 미충족'
        elif sts:
            status, basis = 'review_required', 'Stage7 sense_disambiguation review_required'
        else:
            status, basis = 'dictionary_grounded', '사전 등재 확인, 코퍼스 예문 연결 없음'
        rows.append((h, s, status, basis))
    return rows


def usage_level(con, hid):
    """Stage9 usage_level, reading Stage7-pipeline output from the core220 DB."""
    examples = []
    for rank, shard, sid, cid, method in con.execute(
            "SELECT rank, source_shard, sentence_id, candidate_id, method FROM c220.selected_examples_public "
            "WHERE headword_id=? ORDER BY rank", (hid,)):
        tbl = 's6.sentences' if shard == 's6' else 's6b.sentences'
        text = con.execute(f'SELECT original_text FROM {tbl} WHERE sentence_id=?', (sid,)).fetchone()
        dist = con.execute('SELECT distribution_status FROM c220.example_candidates WHERE id=?', (cid,)).fetchone()
        examples.append(dict(rank=rank, source_shard=shard, sentence_id=sid, text=text[0] if text else None,
                             distribution_status=dist[0] if dist else None, selection_method=method))
    collocations = [dict(head=h, dependent=d, pattern_type=pt, logdice=round(ld, 2) if ld else None, confidence=cf)
                    for h, d, pt, ld, cf in con.execute(
                        "SELECT head_lemma, dependent_lemma, pattern_type, logdice, confidence FROM c220.collocations "
                        "WHERE headword_id=? AND phase=? AND review_status='meets_threshold' AND min_occurrence_threshold=5",
                        (hid, PHASE))]
    chunks = [dict(phrase=p, pattern_type=pt, confirmed=bool(c)) for p, pt, c in con.execute(
        "SELECT phrase, pattern_type, confirmed FROM c220.chunks WHERE linked_headword_ids_json LIKE ? AND confirmed=1",
        (f'%{hid}%',))]
    return dict(examples=examples, collocations=collocations, chunks=chunks,
                phrasal_verbs=[c for c in chunks if c['pattern_type'] == 'phrasal_verb'], grammar_patterns=[])


def contrast_level(con, hid, relations):
    """Stage9 contrast_level; synonyms/antonyms from Stage8's WordNet direct relations for this
    word (Stage8's own table only covers Pilot50/Beta600). Embedding-estimated relations are not
    computed -- they need Stage8's sense embedding cache, which does not cover these words."""
    out = s9cards.contrast_level(con, _OutCon(con), hid, None)
    seen = {(s['headword_id'], s['relation_type']) for s in out['synonyms'] + out['antonyms']}
    for src, tgt, rtype in relations:
        if src != hid or rtype not in ('synonym', 'antonym') or (tgt, rtype) in seen:
            continue
        seen.add((tgt, rtype))
        sp = con.execute('SELECT spelling FROM s5b.stage4_headwords WHERE id=?', (tgt,)).fetchone()
        entry = dict(headword_id=tgt, spelling=sp[0] if sp else None, relation_type=rtype, similarity=None)
        (out['antonyms'] if rtype == 'antonym' else out['synonyms']).append(entry)
    return out


class _OutCon:
    """Stands in for Stage9's out_con: sense_status from the core220 DB, explanations from
    stage9.sqlite (Stage9's explanation engine already covers spelling/pronunciation pairs for
    most of the vocabulary)."""
    def __init__(self, con):
        self.con = con

    def execute(self, sql, params=()):
        sql = sql.replace('FROM sense_status', 'FROM c220.sense_status').replace('FROM explanations', 'FROM s9.explanations')
        return self.con.execute(sql, params)


def topup_pilot_examples(con, pilot_cards, target=20):
    """Pilot50 cards keep their examples unchanged and in order (authored enrichment refers to
    them); cards with fewer than `target` (Stage7 max_examples_per_word) get the highest-scoring
    remaining public Stage7 pilot_50 candidates appended, interleaved across senses, one per
    sentence, skipping texts already on the card."""
    if 's7' not in {r[1] for r in con.execute('PRAGMA database_list')}:
        con.execute(f"ATTACH DATABASE 'file:{ROOT / 'stage7' / 'output' / 'stage7.sqlite'}?mode=ro' AS s7")
    added = 0
    for hid, card in pilot_cards.items():
        ex = card['usage']['examples']
        if len(ex) >= target:
            continue
        sids = {e['sentence_id'] for e in ex}
        texts = {(e['text'] or '').strip().lower() for e in ex}
        queues = {}
        for cid, sense, shard, sid in con.execute(
                "SELECT c.id, COALESCE(sd.final_sense_id, sd.baseline_sense_id), c.source_shard, c.sentence_id "
                "FROM s7.example_candidates c JOIN s7.example_scores sc ON sc.candidate_id = c.id "
                "LEFT JOIN s7.sense_disambiguation sd ON sd.candidate_id = c.id "
                "WHERE c.headword_id=? AND c.phase='pilot_50' AND c.distribution_status='allowed_with_conditions' "
                "ORDER BY sc.total_score DESC", (hid,)):
            if sid not in sids:
                queues.setdefault(sense, []).append((shard, sid))
        rank = max((e['rank'] for e in ex), default=0)
        while len(ex) < target and any(queues.values()):
            for sense in list(queues):
                if not queues[sense] or len(ex) >= target:
                    continue
                shard, sid = queues[sense].pop(0)
                if sid in sids:
                    continue
                tbl = 's6.sentences' if shard == 's6' else 's6b.sentences'
                row = con.execute(f'SELECT original_text FROM {tbl} WHERE sentence_id=?', (sid,)).fetchone()
                text = row[0] if row else None
                if not text or text.strip().lower() in texts:
                    continue
                sids.add(sid)
                texts.add(text.strip().lower())
                rank += 1
                ex.append(dict(rank=rank, source_shard=shard, sentence_id=sid, text=text,
                               distribution_status='allowed_with_conditions', selection_method='topup_public_pilot'))
                added += 1
    return added


def annotate_example_senses(con, cards, db_alias, phase):
    """Tags every card example with Stage7's sense disambiguation for that sentence (sense_id +
    final_status), so Stage14 can attach examples to the exact sense they were confirmed for."""
    tagged = 0
    for hid, card in cards.items():
        for ex in card['usage']['examples']:
            row = con.execute(
                f"SELECT sd.final_sense_id, sd.final_status FROM {db_alias}.example_candidates c "
                f"JOIN {db_alias}.sense_disambiguation sd ON sd.candidate_id = c.id "
                f"WHERE c.headword_id=? AND c.sentence_id=? AND c.phase=? LIMIT 1", (hid, ex['sentence_id'], phase)).fetchone()
            ex['sense_id'] = f"wn::{row[0]}" if row and row[0] else None
            ex['sense_status'] = row[1] if row else None
            tagged += bool(row and row[0])
    return tagged


def main():
    global s8rel
    words = json.loads(WORDLIST.read_text())['words']
    hids = [w['headwordId'] for w in words]
    con = s9connect.connect()
    con.execute(f"ATTACH DATABASE '{CORE_DB}' AS c220")
    con.execute(f"ATTACH DATABASE 'file:{ROOT / 'stage9' / 'output' / 'stage9.sqlite'}?mode=ro' AS s9")
    con.execute('CREATE TABLE IF NOT EXISTS c220.sense_status (headword_id TEXT, sense_id TEXT, status TEXT, basis TEXT, PRIMARY KEY (headword_id, sense_id))')
    con.execute('DELETE FROM c220.sense_status')
    con.executemany('INSERT INTO c220.sense_status VALUES (?,?,?,?)', sense_status_rows(con, hids))

    # Stage8 WordNet direct relations (1-hop), same function Stage8 used for Pilot50/Beta600.
    saved = sys.modules.pop('connect')
    sys.path.insert(0, str(ROOT / 'stage8' / 'scripts'))
    s8rel = _load('s8_semantic_relations', ROOT / 'stage8' / 'scripts' / 'semantic_relations.py')
    sys.modules['connect'] = saved
    rel = [(r[0], r[1], r[6]) for r in s8rel.wordnet_direct_relations(con, hids)]

    cards = {}
    out = _OutCon(con)
    for w in words:
        hid = w['headwordId']
        word = s9cards.word_level(con, hid, w['spelling'])
        senses = s9cards.sense_level(con, out, hid)
        usage = usage_level(con, hid)
        contrast = contrast_level(con, hid, rel)
        comp = s9cards.completeness(word, senses, usage, contrast)
        cards[hid] = dict(schema_version=s9cards.SCHEMA_VERSION, word=word, senses=senses, usage=usage,
                          contrast=contrast, completeness=comp)
    con.commit()

    # Distractor candidates straight from Stage8 (read-only), same shape as export_bundle.py.
    s8 = sqlite3.connect(f"file:{ROOT / 'stage8' / 'output' / 'stage8.sqlite'}?mode=ro", uri=True)
    ph = ','.join('?' * len(hids))
    distractors = {}
    for t, c, kind, status, pm in s8.execute(
            f"SELECT target_headword_id, candidate_headword_id, source_kind, status, pos_match FROM distractors "
            f"WHERE target_headword_id IN ({ph})", hids):
        distractors.setdefault(t, []).append(dict(candidate=c, kind=kind, status=status, pos_match=pm))
    s9 = sqlite3.connect(f"file:{ROOT / 'stage9' / 'output' / 'stage9.sqlite'}?mode=ro", uri=True)
    explanations = {r[0]: dict(type=r[1], a=r[2], b=r[3], text=r[4]) for r in s9.execute(
        f"SELECT id, explanation_type, ref_headword_a, ref_headword_b, text FROM explanations "
        f"WHERE ref_headword_a IN ({ph}) OR ref_headword_b IN ({ph})", hids + hids)}

    pilot = json.loads(PILOT_BUNDLE.read_text())
    pilot_topup = topup_pilot_examples(con, pilot['cards'])
    sense_tagged = annotate_example_senses(con, pilot['cards'], 's7', 'pilot_50') + annotate_example_senses(con, cards, 'c220', PHASE)
    bundle = dict(pilot)
    bundle['phase'] = 'core_220'
    bundle['cards'] = {**pilot['cards'], **cards}
    bundle['distractors'] = {**pilot['distractors'], **distractors}
    bundle['explanations'] = {**pilot['explanations'], **explanations}
    bundle['word_count'] = len(bundle['cards'])
    bundle['core220_extension'] = dict(wordlist='stage10/config/core220_extension_wordlist.json', added=len(cards))
    OUT_BUNDLE.write_text(json.dumps(bundle, ensure_ascii=False, default=str))

    ex = Counter(min(len(c['usage']['examples']), 20) // 5 * 5 for c in cards.values())
    print(json.dumps(dict(cards=len(bundle['cards']), new=len(cards), pilot_topup=pilot_topup, sense_tagged=sense_tagged, bytes=OUT_BUNDLE.stat().st_size,
                          examples_hist=dict(sorted(ex.items())),
                          zero_examples=[c['word']['spelling'] for c in cards.values() if not c['usage']['examples']],
                          with_collocations=sum(1 for c in cards.values() if c['usage']['collocations']),
                          with_synonyms=sum(1 for c in cards.values() if c['contrast']['synonyms']),
                          with_distractors=len(distractors)), ensure_ascii=False))


if __name__ == '__main__':
    main()
