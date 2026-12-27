"""Stage 5C orchestrator. Opens Stage 5B's 945MB database via ATTACH in read-only mode
(mode=ro) instead of copying it -- Stage 5C's own database stays small (only the newly
computed pool/foundation/inflection/licensing/pilot tables). Stage 5B (and everything
upstream of it) is never written to. Rebuilds from scratch into a .pending file and
atomically replaces the final file every run, so re-running never duplicates rows.

Run: python build_all.py --stage5b ../stage5b/output/nativelex_stage5b.sqlite --out output
"""
import argparse
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import build_foundation_and_inflection
import build_licensing_and_priority
import build_pilot_and_beta
import build_pools


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage5b', type=Path, default=Path('../stage5b/output/nativelex_stage5b.sqlite'))
    parser.add_argument('--out', type=Path, default=Path('output'))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    final_path = args.out / 'nativelex_learning_pools.sqlite'
    pending_path = args.out / 'nativelex_learning_pools.pending.sqlite'
    pending_path.unlink(missing_ok=True)

    con = sqlite3.connect(pending_path, uri=True)
    con.execute(f"ATTACH DATABASE 'file:{args.stage5b.resolve()}?mode=ro' AS s5b")

    report = {'built_at': datetime.now(timezone.utc).isoformat()}
    build_foundation_and_inflection.build(con, report)
    build_pools.build(con, report)
    build_licensing_and_priority.build(con, report)
    build_pilot_and_beta.build(con, report)

    assert con.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    con.commit()
    con.execute('DETACH DATABASE s5b')
    con.close()
    pending_path.replace(final_path)
    (args.out / 'build_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
