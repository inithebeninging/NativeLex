"""Stage 6 orchestrator -- runs ingestion -> spaCy pipeline -> inverted index -> expression
structures -> quality filters in sequence. Every step is independently idempotent (checked
empirically: re-running the whole sequence reproduces identical row counts across 11 tables,
see stage6/README.md section 13). Stage 1-5C are only ever opened read-only.

Run: python build_all.py --tatoeba-target 100000
"""
import argparse
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV_PY = HERE / 'venv' / 'bin' / 'python'


def run(args_list):
    print('>>>', ' '.join(str(a) for a in args_list))
    subprocess.run([str(VENV_PY)] + [str(a) for a in args_list], check=True, cwd=HERE)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', default='output/corpus.sqlite')
    parser.add_argument('--tatoeba-target', type=int, default=100000)
    parser.add_argument('--n-process', type=int, default=4)
    args = parser.parse_args()

    run(['scripts/ingest_sentences.py', '--db', args.db, '--tatoeba-target', args.tatoeba_target])
    run(['scripts/run_spacy_pipeline.py', '--db', args.db, '--batch-size', 1000,
         '--n-process', args.n_process])
    run(['scripts/build_inverted_index.py', '--db', args.db])
    run(['scripts/build_expression_structures.py', '--db', args.db])
    run(['scripts/apply_quality_filters.py', '--db', args.db, '--config', 'config/quality_filters.json'])
    run(['validate.py'])


if __name__ == '__main__':
    main()
