# NativeLex Stage 4 — 통합 데이터 엔진

Stage 2(어휘 중간 DB)와 Stage 3(표현/정제 산출물)를 하나의 조회 가능한 SQLite로 합친다. Stage 1/2/3의 어떤 파일도 쓰지 않으며, Stage 2 DB는 읽기 전용(`mode=ro`)으로만 연다. 이번 단계는 단어를 최종 선별하거나 삭제하지 않고, 분류·빈도·출처 정보를 조회 가능한 구조로 재정리하는 것까지만 다룬다.

## 실행

```bash
python -m pip install -r ../nativelex_stage2/requirements.txt  # 필요 없음: stdlib만 사용
python build_integrated_db.py \
  --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite \
  --stage3 ../data_engine/output \
  --source-rights ../data_engine/source_rights.json \
  --out output
python validate.py --db output/nativelex_integrated.sqlite \
  --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite
```

외부 패키지가 필요 없다(`sqlite3`, `json`, `pathlib` 등 표준 라이브러리만 사용). 매 실행은 `output/nativelex_integrated.pending.sqlite`에 전체를 새로 지은 뒤 원자적으로 `output/nativelex_integrated.sqlite`로 교체하므로, 몇 번을 다시 실행해도 행이 중복되지 않는다(검증 완료, 아래 참고).

## 4계층 구조

**계층 1 — Stage 2 원본 그대로 승계(ID 변경 없음)**
`headwords`(=spelling_groups), `lexical_units`, `observations`, `provenance`, `form_links`, `definition_candidates`, `document_pages`. 모든 기본키는 Stage 2와 **동일한 값**을 그대로 사용한다. 재가공·재해시를 전혀 하지 않았으므로 Stage 2 ↔ Stage 4 조회는 ID를 그대로 써서 바로 가능하다.

**계층 2 — 파생/재계산 가능(언제든 다시 만들 수 있음, 원본 아님)**
- `frequency_summary`: `observations.payload_json`에서 코퍼스별 순위·백만당 빈도·원시 카운트를 꺼내 정규화한 테이블. 원본 JSON은 `extra_json`에 함께 보존.
- `inflection_candidates`: Stage 3의 `inflection_candidates.jsonl`을 (활용형, 기본형) 쌍 단위로 펼친 테이블.

**계층 3 — Stage 3 표현/담화 추출(독립 ID 체계, 아직 어휘와 연결 안 됨)**
`expressions`(이디엄·구동사·PHRASE 통합), `expression_senses`(PHaVE 의미 분할), `dialogue_turns`, 그리고 비어 있는 `expression_headword_links`(향후 표현 속 단어와 `headwords`를 수동/반자동으로 연결할 다리 테이블 — 이번 단계에서는 채우지 않음).

**계층 4 — 출처/라이선스(배포 제한의 근거)**
`sources`(기존 `source_rights.json`의 값을 그대로 저장, 판정 변경 없음), `dataset_source_map`(자유 문자열 dataset/source/file 값 → `sources.source_key` 매핑). `distribution_eligible_observations` / `_expressions` / `_dialogue_turns` 뷰는 **fail-closed**로 동작한다 — 매핑이 없거나 상태가 `unresolved`인 출처는 기본적으로 제외되며, 명시적으로 `allowed_with_conditions`로 분류된 출처만 통과한다.

**필터링 준비(섹션 4) — `vocabulary_classification`**
14개 분류값 + `판정 불확실`을 CHECK 제약으로 강제한다. 이번 단계에서 실제로 자동 배정한 것은 **`활용형`뿐**이다(Stage 2 `form_links`에 자기참조가 아닌 활용형 증거가 있는 경우). 인명/지명/브랜드/기관명/약어/오탈자/고어/전문어휘/초고빈도기초어휘 등은 이를 판정할 외부 사전·고유명사 목록이 아직 없으므로 전부 `판정 불확실`로 남겨두었다 — 근거 없는 추측을 피하기 위한 의도적 설계다. `casefold_siblings` 뷰는 `Apple/apple`, `Bill/bill`, `May/may`처럼 대소문자만 다른 변이형을 구조적으로(추측 없이) 드러내, 사람이 고유명사 여부를 판단할 때 참고할 수 있게 한다.

## 빈도 정규화 규칙

- 코퍼스 간 숫자를 **합산하지 않는다**. `frequency_summary`는 데이터셋별로 한 행씩 쌓이며, 같은 단어라도 SUBTLEX/COCA/NGSL 값이 각자 그대로 남는다.
- **lemma와 surface를 구분**한다(`representation` 컬럼). COCA는 lemma 합산치와 surface(표면형) 실제 출현형을 별도 데이터셋으로 제공하므로 섞지 않았다.
- 표본에 없는 단어는 **빈도 0이 아니라 "행 없음"**으로 남는다. `headwords`에 있지만 `frequency_summary`에 없는 2,245개 표제어가 이 경우다.
- `COCA-*-subgenres`(장르별 세부 카운트)와 `COCA-*-form-links`(활용형 증거용, 이미 `form_links`에 보존됨)는 단일 순위/빈도 값이 아니므로 `frequency_summary`에 넣지 않고 원본 `observations`에만 남겨두었다(필요 시 `payload_json`에서 별도로 꺼낼 수 있음).
- 이번 단계에서 **학습 우선순위는 계산하지 않는다**. `frequency_summary`는 조회용 정규화일 뿐, 어떤 순위/대표값을 "우선순위"로 쓸지는 결정하지 않았다.

## 파일 목록

```
stage4/
├── build_integrated_db.py   # 통합 DB 생성 스크립트 (재실행해도 중복 없음)
├── validate.py                # 무결성/ID보존/빈도추출률/결측비율/대표단어 검증
├── README.md
└── output/
    ├── nativelex_integrated.sqlite   # 통합 DB (약 383MB)
    └── build_report.json              # 마지막 실행의 테이블별 건수·결측 요약
```
