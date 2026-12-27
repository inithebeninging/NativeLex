# NativeLex Stage 8 — Semantic Relations & Confusable Vocabulary Engine

Stage1~7B 파일/DB는 전혀 수정하지 않는다. 모든 연결은 `ATTACH DATABASE 'file:...?mode=ro'`로만
수행한다. 임베딩 모델은 Stage7의 venv(`stage7/venv`)를 그대로 재사용했다 — **신규 설치/다운로드 없음**.

## 실행 순서

```bash
PY=../stage7/venv/bin/python
cd stage8/scripts
$PY schema.py
$PY sense_embeddings.py --phase pilot_50 && $PY sense_embeddings.py --phase beta_600
$PY semantic_relations.py --phase pilot_50 && $PY semantic_relations.py --phase beta_600
$PY spelling_confusion.py --phase pilot_50 && $PY spelling_confusion.py --phase beta_600
$PY pronunciation_confusion.py --phase pilot_50 && $PY pronunciation_confusion.py --phase beta_600
$PY grammar_collocation_compare.py
$PY distractor_validation.py
$PY question_candidates.py --phase pilot_50 && $PY question_candidates.py --phase beta_600
$PY stage7b_residual_warnings.py
$PY ai_enrichment_report.py
$PY phase_c_readiness.py
$PY export_deliverables.py
$PY ../validate.py
```

## 설계 판단

- **임베딩 3종 분리**: sense(사전 정의+동의어+사전예문), context(Stage7 선택 예문 실사용 문맥),
  aggregate(표제어+POS 평균, 개별 의미 벡터의 대체가 아님). 다의어는 의미마다 별도 벡터 유지 —
  `bear`는 11개 WordNet 의미가 11개 벡터로 분리 저장됨.
- **WordNet/Kaikki 자동 병합 금지**: Stage6B의 `merge_candidate_pairs`(2,659건, confirmed=0 고정) 원칙을
  그대로 승계. Stage8도 유사도만으로 두 사전의 의미를 병합하지 않는다.
- **1-hop 범위 확장**: Pilot50/Beta600 각 단어의 WordNet 직접관계를 따라가 Core Pool 전체로 확장 —
  Pilot50에서 1,554개, Beta600에서 5,124개의 **새 Core Pool 헤드워드**가 관계 대상으로 추가 발견됨.
- **validated_distractor는 코드가 절대 부여하지 않음**: `distractor_validation.py`는 최대
  `distractor_candidate`/`ambiguous_answer`/`rejected_distractor`까지만 자동 판정하고, 최종 확정은
  사람 검수를 거쳐야 한다는 요구사항을 코드 레벨에서 강제했다(실제로 0건 자동 승격 확인).
- **철자/발음 혼동 탐색 효율화**: 2-gram 역색인 + 길이버킷(±2)으로 O(N²) 회피. Phase C 준비 단계에서
  전체 Master Pool(75,273개) 기준 인덱스 구축은 0.24초로 확인했으나, 2-gram만으로는 단어당 평균 18,340개
  후보가 걸려 선별력이 부족함을 발견 — **3-gram 추가 또는 사전 길이버킷 적용 순서 변경이 Phase C 본실행
  전 필요**(Stage8에서는 실행하지 않고 발견만 기록).
- **문법 관측 ≠ 문법 가능성의 전부도 아니고 부정도 아님**: `rise`에서 `verb_dobj` 패턴이 실제 코퍼스에
  관측됐으나(`transitive_intransitive=코퍼스_관측_있음`), `rise`는 전통적으로 자동사다. 샘플 object
  (building/bulge/centimeter 등)를 보면 spaCy 의존구문 분석 오류일 가능성이 있어 **사람 검수 없이 이
  결과를 "rise가 타동사로도 쓰인다"는 확정 근거로 쓰지 않도록 ai_enrichment_queue에 올려야 함** (현재
  미등록 — Stage8 다음 패스에서 추가 권장).

## 산출물

```
stage8/
├── README.md
├── config/relation_policy.json, distractor_policy.json
├── scripts/ (connect, schema, wordlist, sense_embeddings, semantic_relations,
│             spelling_confusion, pronunciation_confusion, grammar_collocation_compare,
│             distractor_validation, question_candidates, stage7b_residual_warnings,
│             ai_enrichment_report, phase_c_readiness, export_deliverables)
├── validate.py
└── output/
    ├── stage8.sqlite (경량 DB, 235MB — 원본 대용량 DB 복제 없음)
    ├── pilot_50_semantic_relations.jsonl, pilot_50_confusable_words.jsonl,
    │   pilot_50_distractor_candidates.jsonl
    ├── beta_600_relation_coverage.csv
    ├── spelling_confusion_review.csv, pronunciation_confusion_review.csv,
    │   semantic_contrast_review.csv, ambiguous_question_review.csv
    ├── ai_enrichment_required.jsonl
    ├── phase_c_readiness.json
    └── validation_report.json
```

## 알려진 한계

- `semantic_relations.py`의 임베딩-추정 단계가 `--phase` 인자와 무관하게 캐시된 전체 벡터 집합(Pilot+Beta
  통합)에 대해 매번 다시 계산됨 — 결과 정확성에는 문제없으나(INSERT OR IGNORE로 중복 무해) 비효율적.
  Stage8 다음 패스에서 phase 스코프 필터링 권장.
- Phase C는 실행하지 않았으며 비용 추정만 제공한다(`phase_c_readiness.json`).
