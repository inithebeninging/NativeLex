"""Stage 5B section 6: experimental, non-final learning-priority indicators. Each indicator is
stored on its OWN scale (never summed with another corpus's numbers); a single illustrative
composite is also stored but explicitly labeled experimental. Context-diversity and collocation
data do not exist yet in this project and are NOT fabricated here -- those fields are simply
absent, not guessed.
"""
import json

SCHEMA = """
CREATE TABLE IF NOT EXISTS priority_indicators (
  headword_id TEXT PRIMARY KEY,
  frequency_tier INTEGER,              -- 1 (very common) .. 5 (rare/unseen), from best single available source
  frequency_source TEXT,               -- which corpus/edition produced frequency_tier
  modern_fit INTEGER NOT NULL,         -- 1 = no archaic/obsolete direct sense, 0 = all direct senses archaic/obsolete
  dictionary_confidence TEXT NOT NULL CHECK (dictionary_confidence IN ('direct','bridge_only','none')),
  general_learning_value INTEGER NOT NULL,  -- 1 if a direct general (non-name, non-specialized-only) sense exists
  specialization_rarity_note TEXT,     -- free text: which specialized/rare tags apply, informational only
  sense_expansion_value INTEGER NOT NULL,   -- count of distinct direct WordNet senses (polysemy)
  experimental_composite_score REAL NOT NULL,
  composite_is_final INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL
);
"""

NOTE = ('실험적 비교용 지표이며 최종 가중치가 아님. 콜로케이션·문맥 다양성 데이터는 아직 없어 포함하지 않음 '
        '(임의 생성 금지).')


def _frequency_tier(dst, hid):
    row = dst.execute(
        "SELECT rank FROM stage4_frequency_summary WHERE headword_id=? AND corpus_edition='COCA-top5000' "
        "AND representation='lemma' AND rank IS NOT NULL ORDER BY rank LIMIT 1", (hid,)).fetchone()
    if row:
        rank = row[0]
        tier = 1 if rank <= 500 else 2 if rank <= 2000 else 3 if rank <= 5050 else 4
        return tier, 'COCA-top5000(lemma)'
    row = dst.execute(
        "SELECT rank FROM stage4_frequency_summary WHERE headword_id=? AND corpus_edition='NGSL-1.2' "
        "AND rank IS NOT NULL LIMIT 1", (hid,)).fetchone()
    if row:
        rank = row[0]
        tier = 1 if rank <= 500 else 2 if rank <= 1500 else 3
        return tier, 'NGSL-1.2'
    row = dst.execute(
        "SELECT freq_per_million FROM stage4_frequency_summary WHERE headword_id=? AND corpus_edition='SUBTLEX-US' "
        "AND freq_per_million IS NOT NULL LIMIT 1", (hid,)).fetchone()
    if row:
        freq = row[0]
        tier = 2 if freq >= 10 else 3 if freq >= 1 else 4
        return tier, 'SUBTLEX-US'
    return None, None  # no frequency evidence at all -- NOT treated as rare/tier-5


def build(dst, report):
    dst.executescript(SCHEMA)
    cur = dst.cursor()
    headwords = [r[0] for r in dst.execute('SELECT id FROM stage4_headwords')]
    direct_sense_count = {}
    for hid, in dst.execute(
            "SELECT DISTINCT headword_id FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0"):
        direct_sense_count[hid] = direct_sense_count.get(hid, 0) + 1
    archaic_only = {r[0] for r in dst.execute(
        "SELECT headword_id FROM precise_filter_decision WHERE decision_detail='사실상_사용되지_않는_고어_폐어'")}
    direct_general = {r[0] for r in dst.execute("SELECT headword_id FROM tags_v2 WHERE tag='일반_어휘'")}
    bridge_only_hw = {r[0] for r in dst.execute(
        "SELECT DISTINCT headword_id FROM headword_dictionary_senses_v2 "
        "WHERE match_method='stage4_lemma_bridge' AND headword_id NOT IN "
        "(SELECT headword_id FROM headword_dictionary_senses_v2 WHERE register_tags_suppressed=0)")}
    specialized_notes = {}
    for hid, tag, basis in dst.execute(
            "SELECT headword_id, tag, basis FROM tags_v2 WHERE tag IN ('전문_어휘','희귀_어휘','고어_폐어','약어')"):
        specialized_notes.setdefault(hid, []).append(f'{tag}({basis[:40]})')

    rows = []
    for hid in headwords:
        tier, source = _frequency_tier(dst, hid)
        modern_fit = 0 if hid in archaic_only else 1
        if hid in direct_general:
            conf = 'direct'
        elif hid in bridge_only_hw:
            conf = 'bridge_only'
        else:
            conf = 'none'
        glv = int(hid in direct_general)
        sense_count = direct_sense_count.get(hid, 0)
        freq_component = (6 - tier) if tier else 2.5  # neutral mid-value when truly unknown, not penalized to 0
        composite = (freq_component * 1.0 + modern_fit * 2.0 + glv * 2.0 +
                     {'direct': 2, 'bridge_only': 1, 'none': 0}[conf] * 1.0 + min(sense_count, 5) * 0.4)
        rows.append((hid, tier, source, modern_fit, conf, glv,
                      '; '.join(specialized_notes.get(hid, [])) or None, sense_count,
                      round(composite, 3), 0, NOTE))

    cur.executemany('INSERT OR IGNORE INTO priority_indicators VALUES (?,?,?,?,?,?,?,?,?,?,?)', rows)
    dst.commit()
    report['priority_indicators'] = {
        'rows': len(rows), 'with_frequency_tier': sum(1 for r in rows if r[1] is not None),
        'modern_fit_0': sum(1 for r in rows if r[3] == 0),
        'dictionary_confidence_counts': {
            c: sum(1 for r in rows if r[4] == c) for c in ('direct', 'bridge_only', 'none')},
        'note': NOTE,
    }
