"""Stage 9 unified read-only connection: Stage5B/5C/6/6B/7/7B/8 all attached, nothing duplicated."""
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
STAGE5B_DB = ROOT / 'stage5b' / 'output' / 'nativelex_stage5b.sqlite'
STAGE5C_DB = ROOT / 'stage5c' / 'output' / 'nativelex_learning_pools.sqlite'
STAGE6_DB = ROOT / 'stage6' / 'output' / 'corpus.sqlite'
STAGE6B_DB = ROOT / 'stage6b' / 'output' / 'corpus_expansion.sqlite'
STAGE7_DB = ROOT / 'stage7' / 'output' / 'stage7.sqlite'
STAGE7B_DB = ROOT / 'stage7b' / 'output' / 'stage7b.sqlite'
STAGE8_DB = ROOT / 'stage8' / 'output' / 'stage8.sqlite'


def connect():
    con = sqlite3.connect(f'file:{STAGE5C_DB.resolve()}?mode=ro', uri=True)
    con.execute(f"ATTACH DATABASE 'file:{STAGE5B_DB.resolve()}?mode=ro' AS s5b")
    con.execute(f"ATTACH DATABASE 'file:{STAGE6_DB.resolve()}?mode=ro' AS s6")
    con.execute(f"ATTACH DATABASE 'file:{STAGE6B_DB.resolve()}?mode=ro' AS s6b")
    con.execute(f"ATTACH DATABASE 'file:{STAGE7_DB.resolve()}?mode=ro' AS s7")
    con.execute(f"ATTACH DATABASE 'file:{STAGE7B_DB.resolve()}?mode=ro' AS s7b")
    con.execute(f"ATTACH DATABASE 'file:{STAGE8_DB.resolve()}?mode=ro' AS s8")
    return con


ROOT9 = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT9 / 'config' / 'content_policy.json').read_text())
