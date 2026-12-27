# NativeLex Stage 9 — Learning Content Assembly & AI Cost Minimization

Stage1~8 파일/DB는 전혀 수정하지 않는다. 모든 연결은 ATTACH mode=ro만 사용. 임베딩 모델/venv는 Stage7의
것을 그대로 재사용했다 — 신규 다운로드 없음.

## 실행 순서

```bash
PY=../stage7/venv/bin/python
cd stage9/scripts
$PY schema.py
$PY explanation_engine.py
$PY example_integration.py
$PY sense_status.py
$PY assemble_cards.py --phase pilot_50 && $PY assemble_cards.py --phase beta_600
$PY question_factory_prep.py --phase pilot_50 && $PY question_factory_prep.py --phase beta_600
$PY stage8_efficiency.py
$PY ai_editing_package.py
$PY export_deliverables.py
$PY storage_and_reports.py
$PY ../validate.py
```

## 핵심 발견 및 설계 판단

- **Stage8 57,170건 편집작업의 82.04%(46,900건)가 규칙으로 자동 해결됨** — 그중 97.6%는 spelling_confusion/
  pronunciation_confusion 테이블에 이미 있던 levenshtein/phoneme_edit_distance 등 "검증된 수치"를 문장
  템플릿에 대입한 것뿐, AI 판단이 필요 없었다. 남은 10,270건 중 실제 AI/사람 편집 패키지로 추린 건 5,011건
  (merge_candidate_pairs처럼 특정 headword에 귀속되지 않는 2,659건 등은 패키지 대상에서 제외).
- **공개배포 커버리지 비대칭 발견(Beta600)**: Beta600 600단어 중 Stage7의 예문/콜로케이션 데이터를 가진 단어는
  **129개뿐**이다. 원인은 Stage7이 "구정(오염된) Beta600" 목록으로 실행됐고, Stage7B가 그 이후에 목록을
  보정했기 때문 — 신규/교체된 472개 단어는 Stage7의 예문 파이프라인을 거친 적이 없다. Pilot50은 전혀 영향받지
  않는다(고정 목록, Stage7이 처음부터 이 목록으로 실행됨). 이는 Stage9의 버그가 아니라 **Stage7→7B 수정 순서에서
  발생한 구조적 공백**이며, 스펙이 요구한 그대로("Beta600은 데이터 구조와 자동화 가능성을 검증하는 용도") 정확히
  이 공백을 드러내는 역할을 했다. 다음 단계에서 보정된 600단어 전체에 대해 Stage7 예문/콜로케이션 파이프라인을
  재실행하는 작업이 필요하다.
- **카드 PK 충돌 발견 및 수정**: `cards` 테이블 PK를 처음에 `headword_id`만으로 설계했더니, Pilot50에도
  Beta600에도 모두 속하는 단어("running")의 Pilot50 카드가 Beta600 재실행 시 덮어써지는 버그가 즉시 발생했다
  (검증 과정에서 발견). PK를 `(headword_id, phase)` 복합키로 수정해 해결.
- **'bare'가 'bear'의 활용형으로 연결된 사례 발견**: Stage5C `inflection_v2`가 'bare'를 'bear'의 활용형(과거형)
  으로 연결하고 있다. 이는 오류가 아니라 Kaikki에 실제로 등재된 고어적 용법("she bare him a son")이지만,
  현대 영어 학습자에게는 혼란을 줄 수 있어 카드에 그대로 노출하기보다 편집 검토가 필요함을 README에 기록한다
  (Stage7B 파일은 수정하지 않음).

## 산출물

```
stage9/
├── README.md
├── config/content_policy.json, card_schema.json
├── scripts/ (connect, schema, wordlist, explanation_engine, example_integration,
│             sense_status, assemble_cards, question_factory_prep, stage8_efficiency,
│             ai_editing_package, export_deliverables, storage_and_reports)
├── validate.py
└── output/
    ├── stage9.sqlite (285MB, 원본 대용량 DB 복제 없음)
    ├── pilot_50_cards.json, pilot_50_cards.json.gz
    ├── pilot_50_content_coverage.csv, representative_cards_10.md
    ├── editorial_tasks_pilot.jsonl, editorial_tasks_beta.jsonl
    ├── editorial_task_reduction_report.json
    ├── public_content_manifest.json, storage_report.json
    ├── pilot_50/beta_600_question_readiness.json
    └── validation_report.json
```

## 알려진 한계

- Beta600 카드는 사전 정의/발음/품사는 100% 확보되지만, 예문·콜로케이션·Chunk는 129/600 단어만 보유(위 발견 참고).
- 한국어 보조 의미(korean_gloss)는 전 파이프라인에 한국어 사전 데이터가 없어 **전 카드에서 항상 null** —
  추정하지 않고 needs_editorial 상태로 유지했다(의도적 설계, 버그 아님).
