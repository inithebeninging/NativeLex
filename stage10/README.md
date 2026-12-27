# NativeLex Stage 10 — Dynamic Question Factory

Stage1~9 파일/DB는 전혀 수정하지 않는다. 핵심 엔진(`src/`)은 순수 TypeScript이며 `node:fs`를 쓰지 않는다 —
브라우저에서 바로 동작한다. `dataLoader.ts`만 Node 전용 편의 유틸(테스트/시뮬레이션용)이다.

## 실행 순서

```bash
cd stage10
npm install          # typescript/vitest/tsx/@types/node 4개만, 버전 고정(package-lock.json)
npm run build        # tsc -> dist/
npm test             # vitest (13개 단위테스트)
npm run simulate     # 2,000회 시뮬레이션 + 14개 검증 + 산출물 생성

# Beta600 공백 해소 (Python, Stage7 모듈 재사용 - Stage7 파일 미수정)
cd scripts && /path/to/stage7/venv/bin/python beta_gap_fill.py
python3 export_bundle.py
```

## 2. Beta600 공백 처리 — 실측 및 해소

Stage9가 발견한 공백(Beta600 600단어 중 471개가 Stage7 예문 데이터 없음)을 Stage7의 `candidate_search`/
`quality_score`/`sense_disambig`/`dedup_mmr`/`collocations`/`chunks`/`question_prep` 모듈을 **라이브러리로
재사용**해 해소했다. 전체 코퍼스 재분석이나 재임베딩 없이 **정확히 471개 단어만** 대상으로 실행 — Stage7의
`stage7.sqlite`는 전혀 건드리지 않고 Stage10 자체 DB(`output/stage10_gap.sqlite`, 스키마는 Stage7
schema.py의 복사본 + `phase` CHECK 제약만 확장)에 기록했다. 결과: **471/471 단어 전부 예문 후보 확보**,
공개배포 가능 예문은 471개 단어 전체에서 평균 6.8개/단어(총 3,185개) 확보. 처리 시간 약 103초(해소) +
공개프로필 재선별 수 초.

## 3. 발견 및 수정한 버그 (실제 시뮬레이션에서 발견)

1. **`unseen` 상태에서 아무 문제도 못 내는 교착 상태**: 초기 설계는 모든 유형이 `introduced` 이상을
   요구해, 처음 보는 단어는 영원히 `no_question_available`만 반환했다. "단어 소개/정의/듣기"급 4개
   유형의 최소 요구 상태를 `unseen`으로 낮춰 해결 — 동시에 seed 재현성 테스트도 이 버그 때문에 실패하고
   있었음을 함께 확인했다.
2. **오답 후보의 안전 상태가 relation 종류별로 분리 저장돼 있어 교차 누락 발생**: "bear"가 의미 관계로는
   `ambiguous_answer`(복수정답 위험)인데 철자 관계로는 `distractor_candidate`(안전)로 **따로** 저장돼
   있어, 철자 혼동 문제에 `rejected_distractor`/`ambiguous_answer` 단어가 그대로 노출됐다(시뮬레이션에서
   49건 검출). "하나의 후보 단어에 대해 어떤 종류로든 하나라도 안전하지 않다는 판정이 있으면 그 단어는
   해당 표제어에 대해 전면 배제"로 정책을 보수적으로 통일해 해결 — 재시뮬레이션 결과 0건.
3. **타입 질문의 대소문자 처리 정책 혼동**: "철자 정확성"과 "대소문자"를 같은 엄격도로 묶어뒀던 것을
   분리 — 대소문자는 어떤 typed 답변에서도 채점에 영향을 주지 않도록 수정(철자 자체의 정확성 요구는 유지).

## 산출물

```
stage10/
├── README.md, package.json, package-lock.json, tsconfig.json
├── src/
│   ├── types.ts, rng.ts, dataLoader.ts
│   ├── generators/ (12개 독립 모듈 + common.ts + index.ts)
│   ├── distractorSelector.ts, readinessPolicy.ts, answerEvaluator.ts, feedbackEngine.ts
│   ├── questionHistory.ts, learningEvents.ts, questionFactory.ts
│   ├── __tests__/ (3개 파일, 13개 단위테스트)
│   └── simulation/run.ts
├── scripts/ (beta_gap_fill.py, export_bundle.py, schema.py - Stage7 재사용)
├── data/pilot50_bundle.json (5.4MB / gzip 1.2MB)
└── output/
    ├── question_samples_100.json, question_samples_review.md
    ├── question_type_coverage.csv, beta_content_gap_report.csv
    ├── simulation_report.json, validation_report.json
    └── stage10_gap.sqlite (분석용, 웹 배포 대상 아님)
```

## 알려진 한계

- `word_to_definition`/`definition_to_word`처럼 서로 경쟁하는 유형의 생성 비율이 불균형하다
  (2.45% vs 32.35%) — orchestrator가 "셔플 후 첫 성공"으로 유형을 고르기 때문에, 안전한 오답 후보
  유무에 따라 유형별 성공률이 갈린다. 다음 단계에서 가중치 기반 선택으로 개선 권장.
- 단일 단어에 대해 40회 연속 생성하는 이번 시뮬레이션 특성상 반복률이 76.7%로 높게 측정됐다 — 실제
  서비스에서는 여러 단어가 섞여 출제되므로 체감 반복률은 이보다 낮을 것으로 예상되나, 콘텐츠 풀이 작은
  단어(예문/콜로케이션이 적은 단어)에 대한 반복 완화는 추가 설계가 필요하다.
- `collocation_choice`의 일부 예시가 저빈도 PMI 과대추정 영향을 받을 수 있음(Stage7에서 이미 알려진 한계,
  Stage10에서 새로 발견한 것은 아님) — logDice/신뢰도 필드를 문제 데이터에 노출해 두었다.
