"""Validate source retention and ambiguity handling after preprocess.py."""
import argparse
import json
import sqlite3
from pathlib import Path
from preprocess import normalized, source_text

parser = argparse.ArgumentParser()
parser.add_argument('--out', type=Path, default=Path('output'))
args = parser.parse_args()
db = sqlite3.connect(args.out / 'nativelex_staging.sqlite')
assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
assert not db.execute('PRAGMA foreign_key_check').fetchall()
assert normalized('  take   off  ') == 'take off'
assert normalized('US') != normalized('us')
assert normalized("it's") != normalized('its')
assert db.execute("SELECT COUNT(*) FROM observations WHERE dataset='SUBTLEX-US'").fetchone()[0] == 74286
for dataset in ['COCA-top5000-lemmas', 'COCA-top5000-subgenres', 'COCA-top5000-surfaces']:
    # The downloaded workbook actually contains 5,050 data rows per main list.
    assert db.execute('SELECT COUNT(*) FROM observations WHERE dataset=?', (dataset,)).fetchone()[0] == 5050
assert db.execute('''SELECT COUNT(*) FROM observations o JOIN lexical_units u ON o.unit_id=u.id
    JOIN spelling_groups g ON u.group_id=g.id
    WHERE o.dataset='COCA-top5000-lemmas' AND g.spelling IN ('true','false')''').fetchone()[0] == 2
# Different POS survive even when spelling is identical.
for word in ['work', 'run', 'light']:
    pos = {r[0] for r in db.execute('''SELECT DISTINCT u.pos_raw FROM lexical_units u
        JOIN spelling_groups g ON g.id=u.group_id WHERE g.spelling=? AND u.pos_raw!='' ''', (word,))}
    assert len(pos) >= 2, (word, pos)
# Multiple sources' definitions are retained as separate unresolved candidates.
assert db.execute('''SELECT COUNT(*) FROM (SELECT group_id FROM definition_candidates
    GROUP BY group_id HAVING COUNT(DISTINCT source)>1)''').fetchone()[0] > 0
# No source records disappeared through a spelling-only merge.
assert db.execute('''SELECT COUNT(*) FROM observations o WHERE NOT EXISTS
    (SELECT 1 FROM provenance p WHERE p.observation_id=o.id)''').fetchone()[0] == 0
assert db.execute("SELECT COUNT(*) FROM lexical_units WHERE sense_status!='unresolved'").fetchone()[0] == 0
assert db.execute('SELECT COUNT(*) FROM observations').fetchone()[0] == db.execute('SELECT COUNT(DISTINCT id) FROM observations').fetchone()[0]
print('PASS: integrity, complete SUBTLEX retention, POS separation, definition retention, provenance, unresolved senses')
