#!/bin/bash
# Stage 6 section 3: prepared automation for the 1,000,000-sentence beta corpus target.
# NOT executed as part of this stage -- per task instructions, the 1M expansion only happens
# after reviewing the initial-corpus (100k) results and available disk space. This script
# exists so that review-and-go decision requires one command, not a manual replay.
#
# Measured on the 143,655-sentence initial corpus (smoke 10k + initial 100k Tatoeba + fixed
# Wiktionary/State-Dept additions):
#   - corpus.sqlite grew to ~1.2GB  -> projected ~8.4GB at 1,000,000 sentences
#   - spaCy processing throughput: ~2,300-3,200 sentences/sec (n_process=4, en_core_web_sm)
#     -> projected ~5-7 minutes of spaCy time for 1,000,000 sentences
#   - Tatoeba English pool has 2,043,114 sentences total, enough headroom for 1,000,000 without
#     relaxing the English-language filter or reusing rows already sampled at smaller scales.
#
# Usage: ./scale_to_1m.sh --confirm   (refuses to run without --confirm)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$HERE"

if [[ "${1:-}" != "--confirm" ]]; then
  echo "안전장치: --confirm 플래그 없이는 실행하지 않습니다 (자동화 준비 전용, 섹션3/14 지시)."
  echo "사용법: $0 --confirm"
  exit 1
fi

REQUIRED_BYTES=$((10 * 1024 * 1024 * 1024))  # 10GB 여유 공간 요구(8.4GB 추정치 + 여유분)
AVAILABLE_BYTES=$(df -k "$HERE" | tail -1 | awk '{print $4 * 1024}')
if [[ "$AVAILABLE_BYTES" -lt "$REQUIRED_BYTES" ]]; then
  echo "디스크 공간 부족: 필요 약 10GB, 가용 $((AVAILABLE_BYTES / 1024 / 1024 / 1024))GB. 중단합니다."
  exit 1
fi

echo "1) Tatoeba 1,000,000문장까지 재적재(기존 143,655문장은 그대로 재사용, 멱등적)"
./venv/bin/python scripts/ingest_sentences.py --db output/corpus.sqlite --tatoeba-target 1000000

echo "2) spaCy 파이프라인 (체크포인트 지원 - 중단되어도 재실행 시 이어서 처리)"
./venv/bin/python scripts/run_spacy_pipeline.py --db output/corpus.sqlite --batch-size 1000 --n-process 4

echo "3) 역색인 재구축"
./venv/bin/python scripts/build_inverted_index.py --db output/corpus.sqlite

echo "4) Expression Pool 구조 재구축"
./venv/bin/python scripts/build_expression_structures.py --db output/corpus.sqlite

echo "5) 품질 평가 재적용"
./venv/bin/python scripts/apply_quality_filters.py --db output/corpus.sqlite --config config/quality_filters.json

echo "6) 검증"
./venv/bin/python validate.py

echo "완료. output/corpus.sqlite 크기 및 validation_report.json을 확인하세요."
