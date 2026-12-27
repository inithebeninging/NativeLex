"""Stage 8 section 6: grammar/collocation comparison between confusable word pairs. Reuses
Stage6/6B's dependency_pattern_occurrences and Stage5B's Kaikki register tags -- no re-parsing.
A pattern not found in the corpus is labeled '코퍼스_미관측', never reported as grammatically
impossible (the corpus is a sample, not a grammar authority).
"""
import hashlib
import json

import connect

CFG = connect.DIST_CFG['grammar_collocation_compare']


def _id(*parts):
    return hashlib.sha256('\x1f'.join(str(p) for p in parts).encode()).hexdigest()[:24]


def _feature_set(con, hid):
    pos_counts = {}
    for shard, tbl in (('s6', 's6.word_occurrences'), ('s6b', 's6b.word_occurrences')):
        for pos, cnt in con.execute(f'SELECT pos, COUNT(*) FROM {tbl} WHERE headword_id=? GROUP BY pos', (hid,)):
            pos_counts[pos] = pos_counts.get(pos, 0) + cnt
    primary_pos = max(pos_counts, key=pos_counts.get) if pos_counts else None

    dobj_objects, prep_deps, transitive_evidence, particle_deps = set(), set(), 0, set()
    for shard, tbl in (('s6', 's6.dependency_pattern_occurrences'), ('s6b', 's6b.dependency_pattern_occurrences')):
        for ptype, dep_lemma in con.execute(
                f"SELECT pattern_type, dependent_lemma FROM {tbl} WHERE head_headword_id=?", (hid,)):
            if ptype == 'verb_dobj':
                dobj_objects.add(dep_lemma)
                transitive_evidence += 1
            elif ptype == 'verb_prep':
                prep_deps.add(dep_lemma)
            elif ptype == 'verb_particle':
                particle_deps.add(dep_lemma)

    register_tags = set()
    for row in con.execute(
            "SELECT ks.normalized_register_tags_json FROM s5b.headword_kaikki_matches hm "
            "JOIN s5b.kaikki_entries e ON e.id=hm.kaikki_entry_id "
            "JOIN s5b.kaikki_senses ks ON ks.kaikki_entry_id=e.id WHERE hm.headword_id=?", (hid,)):
        register_tags |= set(json.loads(row[0] or '[]'))

    return dict(primary_pos=primary_pos, pos_distribution=pos_counts,
                transitive='코퍼스_관측_있음' if transitive_evidence else '코퍼스_미관측',
                object_sample=sorted(dobj_objects)[:10], preposition_sample=sorted(prep_deps)[:10],
                particle_sample=sorted(particle_deps)[:10], register_tags=sorted(register_tags))


def gerund_infinitive_pattern(con, hid, limit=200):
    """Bounded to sentences where this headword already occurs (not a fresh full-corpus scan)."""
    found_to, found_ing = False, False
    for shard, woc, tok in (('s6', 's6.word_occurrences', 's6.token_analysis'),
                              ('s6b', 's6b.word_occurrences', 's6b.token_analysis')):
        sent_toks = con.execute(
            f"SELECT sentence_id, token_index FROM {woc} WHERE headword_id=? LIMIT ?", (hid, limit)).fetchall()
        for sid, tidx in sent_toks:
            rows = con.execute(
                f"SELECT token_index, surface_form, tag FROM {tok} WHERE sentence_id=? AND "
                f"token_index BETWEEN ? AND ?", (sid, tidx, tidx + 2)).fetchall()
            for ti, surf, tag in rows:
                if ti > tidx and surf.casefold() == 'to':
                    found_to = True
                if ti > tidx and tag == 'VBG':
                    found_ing = True
    if not found_to and not found_ing:
        return '코퍼스_미관측'
    parts = []
    if found_to:
        parts.append('to-부정사')
    if found_ing:
        parts.append('동명사')
    return '+'.join(parts)


def run(con, out_con, pairs_hid):
    rows = []
    feature_cache = {}
    for a_hid, b_hid, a_sp, b_sp in pairs_hid:
        fa = feature_cache.setdefault(a_hid, _feature_set(con, a_hid))
        fb = feature_cache.setdefault(b_hid, _feature_set(con, b_hid))
        ga = feature_cache.setdefault(('gi', a_hid), gerund_infinitive_pattern(con, a_hid))
        gb = feature_cache.setdefault(('gi', b_hid), gerund_infinitive_pattern(con, b_hid))

        comparisons = [
            ('primary_pos', fa['primary_pos'], fb['primary_pos'], 'word_occurrences 최빈 POS', True),
            ('transitive_intransitive', fa['transitive'], fb['transitive'],
             'verb_dobj 패턴 발생 여부 (dependency_pattern_occurrences)', True),
            ('object_type', json.dumps(fa['object_sample'], ensure_ascii=False),
             json.dumps(fb['object_sample'], ensure_ascii=False), 'verb_dobj dependent_lemma 샘플', True),
            ('preposition_collocation', json.dumps(fa['preposition_sample'], ensure_ascii=False),
             json.dumps(fb['preposition_sample'], ensure_ascii=False), 'verb_prep dependent_lemma 샘플', True),
            ('gerund_infinitive_pattern', ga, gb,
             '해당 헤드워드 occurrence 문장(최대 200개) 내 to/VBG 토큰 탐지', True),
            ('register_tag', json.dumps(fa['register_tags'], ensure_ascii=False),
             json.dumps(fb['register_tags'], ensure_ascii=False), 'Kaikki normalized_register_tags_json', False),
        ]
        for feature, va, vb, basis, corpus_obs in comparisons:
            rows.append((a_hid, b_hid, a_sp, b_sp, feature, va, vb, basis, int(corpus_obs)))

    db_rows = [(_id('gcc', *r[:2], r[4]),) + r for r in rows]
    out_con.executemany('INSERT OR IGNORE INTO grammar_collocation_compare VALUES (?,?,?,?,?,?,?,?,?,?)', db_rows)
    out_con.commit()
    return {'pairs_compared': len(pairs_hid), 'rows_written': len(rows)}


def representative_pairs(con):
    pairs = connect.DIST_CFG['grammar_collocation_compare']['representative_test_pairs']
    out = []
    for a, b in pairs:
        ha = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (a,)).fetchone()
        hb = con.execute('SELECT id FROM s5b.stage4_headwords WHERE spelling=?', (b,)).fetchone()
        if ha and hb:
            out.append((ha[0], hb[0], a, b))
    return out


if __name__ == '__main__':
    import schema
    from pathlib import Path
    con = connect.connect()
    out_con = schema.init_db(Path(__file__).resolve().parent.parent / 'output' / 'stage8.sqlite')
    pairs = representative_pairs(con)
    rep = run(con, out_con, pairs)
    con.close()
    out_con.close()
    print(json.dumps(rep, ensure_ascii=False, indent=2))
