# NativeLex Stage 7 — Example Intelligence & Collocation Engine

Stage1~6B는 전혀 수정하지 않는다. Stage6(`corpus.sqlite`, 143,655문장)와 Stage6B(`corpus_expansion.sqlite`,
354,970문장)는 `uri=True` + `ATTACH DATABASE ... mode=ro`로만 연결하며, 두 DB를 복제하지 않는다.
Stage7 자신의 결과 DB(`output/stage7.sqlite`)는 원문 텍스트를 중복 저장하지 않고 `(source_shard, sentence_id)`
참조만 가진다.

## 실행 순서

```bash
cd stage7
python3 -m venv venv && ./venv/bin/pip install -r requirements.txt

# Phase A: Pilot 50 (전체 파이프라인: 후보검색 -> 품질점수 -> 의미구분(Baseline+Enhanced)
#          -> MMR(λ=0.5/0.7/0.85 비교) -> 콜로케이션 -> 청크 -> 문항준비)
./venv/bin/python scripts/pipeline.py --phase pilot_50
./venv/bin/python scripts/export_deliverables.py --phase pilot_50

# Phase B: Beta 600 (잠정, Pilot에서 발견된 문제 수정 후 동일 파이프라인 확장. λ 비교는 생략)
./venv/bin/python scripts/pipeline.py --phase beta_600 --no-compare-lambda
./venv/bin/python scripts/export_deliverables.py --phase beta_600

# Phase C: Core Pool 54,989개 -- 저비용 커버리지/통계만 (임베딩/최종선별 실행 안 함)
./venv/bin/python scripts/core_coverage.py

python3 validate.py
```

## 2. 통합 코퍼스 조회 — 실제 검증 결과

`scripts/unified_corpus.py`로 확인한 실측치 (`output/corpus_collision_report.json`):

- sentence_id **PK 충돌: 0건** — 두 DB는 서로 다른 해시 입력 접두사(`tatoeba`/`kaikki_wn`/`state_dept_dialogues`
  vs `tatoeba_v2`/`gb`)를 쓰므로 설계상 충돌이 발생하지 않는다.
- 보고된 **498,625건은 단순 행 수 합산**(143,655+354,970)이며, `content_hash` 기준 **실제 고유 문장 수는
  496,322건**이다. 차이 2,303건 = stage6 자체중복 8건 + stage6b 자체중복 2,249건 + 교차중복(두 DB에 동일 문장이
  각각 다른 sentence_id로 존재) 58건. 교차중복 샘플: "It was funny.", "Goodbye.", "I know better." 등 — 흔한
  짧은 문장이 Tatoeba와 Gutenberg/추가 Tatoeba 양쪽에 독립적으로 수집된 경우.

## 3~7. 파이프라인 모듈

| 모듈 | 역할 |
|---|---|
| `candidate_search.py` | word_occurrences 배치 조회(헤드워드 전체 IN절 1회), casefold_candidate는 `review_status='casefold_unconfirmed'`로 별도 표시, quality_pass=1 하드필터 |
| `quality_score.py` | 7개 가중치(25/20/15/15/10/10/5) 점수화, 미측정 항목은 `estimated_fields_json`에 명시 |
| `sense_disambig.py` | Baseline(Lesk식 overlap) + Enhanced(all-MiniLM-L6-v2 로컬 임베딩) 비교, margin+POS 합의 모두 만족해야 confirmed |
| `dedup_mmr.py` | exact hash -> normalized hash -> n-gram Jaccard -> MMR(λ 0.5/0.7/0.85), 문서당 상한 34% |
| `collocations.py` | 기존 6개 dependency pattern 재사용 + 신규 `adv_verb`, PMI/logDice는 general_sample+literary_full_pass만 사용(targeted_acquisition/사전예문 제외) |
| `chunks.py` | kaikki_multiword_entries(225,783) 실제 발생 검증 + 자동 2-5gram 발견, 최소 3회 미만은 `candidate_unconfirmed` |
| `question_prep.py` | 토큰/char span(원문+정규화)/굴절/POS/sense/콜로케이션·청크 span/multi-span, 항상 `alternative_answer_possible=1` |
| `core_coverage.py` | Core Pool 54,989개 저비용 커버리지만(임베딩/최종선별 없음) |

## 설계 판단 및 가정

- **Enhanced 임베딩 모델**: `sentence-transformers/all-MiniLM-L6-v2` (Apache-2.0, 22M 파라미터, 384차원,
  실측 디스크 87MB). torch CPU 휠 포함 venv 전체 실측 1.1GB — "수GB 모델/로컬 LLM 금지" 범위 내의 소형 모델로
  판단. CPU에서만 실행(Mac, device='cpu').
- **PMI/logDice 모집단 분리**: Stage6는 `source_id IN ('tatoeba','state_dept_dialogues')`만, Stage6B는
  `acquisition_mode IN ('general_sample','literary_full_pass')`만 자연빈도 모집단으로 사용. `targeted_acquisition`과
  Wiktionary(`stage5b_kaikki`) 예문은 "발견"에는 쓰되 `discovery_only_occurrence_count`로 분리 집계.
- **adv_verb 신규 패턴 / 자동 n-gram 발견 스코프**: 전체 코퍼스 재스캔 대신 "해당 단계의 후보 문장 집합"으로
  스코프를 제한했다. 어떤 단어와 관련된 패턴이든 반드시 그 단어 occurrence가 있는 문장에서만 나타날 수 있으므로
  이는 근사가 아니라 정확한 범위다.
- **Stage6 문장의 self_contained/정규화 span 미측정**: 해당 컬럼/오프셋맵은 Stage6B 스키마에만 존재. Stage6
  문장은 중립값 또는 `null`로 남기고 `estimated_fields_json`/보고서에 명시, 추정치를 실측치처럼 제시하지 않음.
- **Pilot50에서 발견 후 수정 (품질점수)**: 종결부호 없이 잘린 문장(예: ephemeral #1 예문)이 `has_predicate=1`이라는
  이유만으로 고점수(74.99)를 받는 문제 발견 → `no_terminal_punct_penalty`(0.35) 추가, 재점수화 후 67.99로 조정.
- **Pilot50에서 발견 후 수정 (MMR 문서상한 치명적 버그)**: `dedup_mmr.py`의 문서당 상한(34%) 검사가
  `share=(doc_count+1)/(total_selected+1)`로 계산되는데, `total_selected=1`일 때 전혀 겹치지 않는 새 문서라도
  항상 1/2=0.5>0.34가 되어 **두 번째 선택부터 구조적으로 전부 거부**되는 결함을 발견했다 (`paradigm`: 후보 20개
  중 선택 1개, `ubiquitous`: 후보 30개 중 선택 1개, `albeit`: 후보 25개 중 선택 1개 등). `total_selected>=3`일
  때만 상한을 적용하도록 수정 → `paradigm`/`ubiquitous`/`albeit` 모두 20개 선택으로 회복, `bear`의 의미 다양성도
  2~3개→11개로 개선. Beta600 589/598단어가 λ 재비교에서 예상대로 λ가 커질수록(관련성 우선) 다양성이 줄어드는
  정상적인 MMR 트레이드오프를 보이는 것으로 재확인(`bear`: λ0.5→13개 의미, λ0.7→11개, λ0.85→9개).
- **Beta600에서 발견 (Stage5C 자체 데이터 이슈, 수정하지 않음)**: Beta600 잠정목록(Stage5C 산출물, "실험적 점수
  기준 정렬일 뿐" 명시)에 `is/are/did/has/been/had/going/got/made/Tom` 등 기능어·대명사·고유명사로 보이는 항목이
  섞여 있어 후보가 단어당 최대 64,507건까지 발생함을 발견했다. Core Pool 54,989개 전체 커버리지(Phase C)에서도
  `Tom`(67,981문장)·`is`(61,921)·`was`(58,162)가 전체 1위~3위로 동일하게 나타나 Beta600만의 문제가 아니라
  **Core Learning Pool 자체의 분류 이슈**임을 교차 확인했다(Stage5A/5B에서 발견했던 "preserve::중상급" 오분류와
  같은 bug class의 재발로 추정). Stage5C 파일은 수정하지 않았고, Stage7은 성능 안전장치(exact-hash 중복제거 후
  품질점수 상위 500개로 제한, `config/example_ranking.json`의 `pre_dedup_candidate_cap`)로만 대응했다.
  **Stage8/Stage5C 재검토를 명시적으로 권고**한다.

## 산출물

```
stage7/
├── README.md, requirements.txt
├── config/{example_ranking.json, collocation_policy.json}
├── scripts/ (unified_corpus, schema, candidate_search, quality_score, sense_disambig,
│             dedup_mmr, collocations, chunks, question_prep, core_coverage,
│             export_deliverables, pipeline)
├── validate.py
└── output/
    ├── stage7.sqlite (경량 결과 DB -- 원문 비중복 저장)
    ├── corpus_collision_report.json
    ├── pilot_50_examples.jsonl / pilot_50_collocations.jsonl / pilot_50_chunks.jsonl
    ├── beta_600_examples.jsonl / beta_600_collocations.jsonl / beta_600_chunks.jsonl
    ├── pilot_50_coverage.csv / beta_600_coverage.csv / core_pool_coverage.csv
    ├── sense_disambiguation_review.csv, ranking_comparison.csv,
    │   collocation_review.csv, boundary_cases_review.csv
    └── validation_report.json
```
