# NativeLex Stage 6B — Corpus Expansion & Targeted Coverage Improvement

Stage 1~6은 전혀 수정하지 않는다(매 실행 후 SHA-256 비교). Stage6의 corpus.sqlite는 복제하지 않고, Stage6B는 **별도 shard**(`output/corpus_expansion.sqlite`)를 만들어 ATTACH로 함께 조회한다.

## 실행 순서

```bash
cd stage6b
../stage6/venv/bin/python scripts/ingest_gutenberg.py --db output/corpus_expansion.sqlite \
  --catalog corpus_sources/gutenberg_catalog.json --books-dir books
python3 scripts/coverage_gaps.py                      # Pilot50/Beta600/Core 갭 분석
python3 scripts/ingest_tatoeba_v2.py --db output/corpus_expansion.sqlite \
  --gap-json output/coverage_gaps.json --general-target-rank-end 250000
../stage6/venv/bin/python scripts/run_spacy_on_tatoeba.py --db output/corpus_expansion.sqlite
python3 scripts/pos_conflict_analysis.py --db output/corpus_expansion.sqlite
python3 scripts/build_inverted_index_v2.py --db output/corpus_expansion.sqlite
python3 scripts/build_expression_structures_v2.py --db output/corpus_expansion.sqlite
python3 scripts/apply_quality_filters_v2.py --db output/corpus_expansion.sqlite
python3 scripts/learning_units.py --db output/corpus_expansion.sqlite
python3 validate.py
```
(`pos_conflict_analysis.py`는 `build_inverted_index_v2.py`보다 먼저 실행해야 브리지가 정확히 반영된다.)

## 2. 코퍼스 확장 — 실제 결정

7개 후보 중 **Tatoeba 추가분 + Gutenberg 20권만 신규 사용**, Miller Center/Fed/Wikipedia/Wikinews는 Stage6의 조사 결과를 재사용해 **의도적으로 보류**했다(정부·학술 문어체 편중 회피, "한꺼번에 받지 않는다" 지시 — `corpus_sources/gutenberg_catalog.json`과 Stage6 README 참고).

## 3. Targeted Acquisition — 실제 발견한 설계 결함과 수정

- 1차 구현은 "단어 하나라도 포함하면 삽입"이라 거의 모든 문장이 걸려(49,421개 우선순위 단어 중 하나라도 포함할 확률이 매우 높음) **38만 문장이 무분별하게 들어갔다**. 단어별 quota(Pilot50=30, Beta600=20, Core=10)를 두어 **재설계**했다.
- **재실행(멱등성) 검증 중 두 번째 버그 발견**: quota를 매번 처음부터 다시 채우는 바람에 재실행마다 문장이 계속 늘어났다(354,970→413,278). `already_satisfied_counts()`로 기존 DB의 실제 보유량을 먼저 센 뒤 남은 quota만 채우도록 수정, **재실행 시 0건 증가**함을 확인했다.
- 1,943,114개 남은 Tatoeba 문장을 전부 스캔해도 **40,104개 단어는 quota를 못 채웠다** — Tatoeba 자체가 고급 어휘를 구조적으로 담지 못한다는 Stage6의 발견을 재확인.

## 7. POS Conflict 분석 및 브리지

Stage6의 37,965건을 6개 유형으로 분류: 활용형_원형_불일치 12,114 / 동명사_독립명사 11,635 / 분사_독립형용사 9,185 / 문맥_분석_오류가능 4,178 / 고유명사_오매칭가능 853 / **사전_정보_부족 0건**(구조상 애초에 발생 불가능함을 확인). `eating→eat`, `talking→talk`, `going→go` 브리지를 실제 예문으로 검증(README 본문 보고 참고), **31,207/32,934건(94.8%) 브리지 성공**. 처음 구현 시 브리지 테이블이 Stage6의 문장ID에 묶여 있어 Stage6B 자체 데이터에는 적용되지 않는 버그를 발견해 원형 매핑을 문장 독립적으로 재구성했다.

## 8. 학습 단위 재집계

병합 후보는 **정의 텍스트가 사실상 동일할 때만** 플래그하고 자동 병합하지 않음(2,659건, WordNet 78,187 + Kaikki 149,236의 1.1%에 불과 — 대부분 별도 의미로 보존).

## 산출물

```
stage6b/
├── README.md, config/{quality_filters.json, corpus_expansion_policy.json}
├── corpus_sources/{gutenberg_catalog.json, books/pg*.txt}
├── scripts/ (normalize, schema, ingest_gutenberg, ingest_tatoeba_v2, coverage_gaps,
│             run_spacy_on_tatoeba, build_inverted_index_v2, build_expression_structures_v2,
│             apply_quality_filters_v2, pos_conflict_analysis, learning_units)
├── validate.py
└── output/ (corpus_expansion.sqlite, 각종 CSV, validation_report.json)
```
