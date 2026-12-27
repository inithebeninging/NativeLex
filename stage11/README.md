# NativeLex Stage 11 — Adaptive Learning & FSRS Engine

Stage1~10 파일/코드는 전혀 수정하지 않았다. 핵심 엔진(`src/*.ts`, `src/simulation/` 제외)은 순수
TypeScript이며 `node:*` API를 쓰지 않는다 — 브라우저에서 바로 동작한다. `src/validate.ts`,
`src/storageReport.ts`, `src/simulation/**`만 Node 전용 유틸(검증/시뮬레이션/빌드 측정용)이다.

세 엔진(단기 집중학습 / FSRS 장기복습 / 적응형 문제유형 가중치)은 서로 독립적으로 설계했으며, 동일한
결과에 대해 항상 동일하게 처리하도록 강제하지 않았다 — 예: 같은 "정답"이라도 집중학습 중 반복이면
장기 기억 성공으로 전달되지 않고, MCQ 정답은 FSRS Easy로 승급되지 않는다.

## 실행 순서

```bash
cd stage11
npm install          # ts-fsrs 1개 + typescript/vitest/tsx/@types/node (Stage10과 버전 고정 동일)
npm run build        # tsc -> dist/
npm test             # vitest (8개 파일, 35개 단위테스트)
npm run validate     # 16개 검증 + 1개 정성 측정 -> output/validation_report.json
npm run storage-report  # 빌드/의존성/영속 state 용량 측정 -> output/storage_report.json
npm run simulate      # 6개 가상학습자 x 30/90일 시뮬레이션 -> output/*.csv
npx tsx src/simulation/diversityComparison.ts  # 5개 선택 전략 비교 -> output/question_diversity_report.json
```

## 1. ts-fsrs 라이브러리

- 패키지: `ts-fsrs@6.0.1` (설치된 버전을 `node_modules/ts-fsrs/package.json`에서 직접 확인)
- 라이선스: MIT (`node_modules/ts-fsrs/LICENSE`)
- 브라우저 호환: 순수 TS/JS, Node 내장 모듈 의존 없음
- FSRS 자체의 메모리 공식/파라미터는 전혀 수정하지 않았고, 공식 `generatorParameters({ request_retention, enable_fuzz })` 옵션으로만 설정했다 (`src/fsrsAdapter.ts`).
- `Card`/`RecordLog` 타입은 패키지가 이름으로 export하지 않아 `ReturnType<typeof createEmptyCard>` / `ReturnType<typeof fsrs>`로 구조적으로 유도했다.
- `Rating.Manual(0)`은 `.next()`가 받지 않는 값이라 `FsrsRating` 타입에서 제외했다.

### 카드 단위(granularity) 결정

**(headwordId, senseId) 쌍마다 카드 1개** — 의미가 명확히 구분된(disambiguated) sense일 때만. Stage10의
`senseId`가 `'candidate'`(아직 명확히 구분되지 않은 placeholder)인 경우 단어 단위 fallback 카드로 기록한다
(`cardKeyFor()` → `${headwordId}::_word_level`). **문제 유형(question type)별로는 절대 카드를 분리하지
않는다** — 그렇게 하면 카드 수가 폭발하고 복습 부담이 비현실적으로 커진다. 애매한 sense를 특정 sense의
기억 성공으로 단정하지 않기 위해 명확한 sense에서만 sense-level 카드를 만든다.

## 2. 단기 집중학습 ↔ 장기 FSRS 연동

`src/intensiveLearning.ts`가 신규 단어의 단기 노출(기본 4회/일, 조정 가능, 하드코딩된 17회 없음)을
담당하고, `src/learningOrchestrator.ts`가 둘을 연결한다.

- 같은 집중학습 블록 내 반복은 각각 독립된 장기 복습 성공으로 기록하지 않는다 — 블록당 **첫 번째 성공만**
  FSRS로 전달한다(`forwardedToFsrsThisBlock` 플래그).
- 집중학습 블록이 세션 도중 완료(`completed=true`)된 뒤 **같은 날** 추가로 노출되는 경우도 다시 FSRS로
  전달되지 않도록 `lastForwardedDateByWord`(UTC 날짜 문자열 키)로 날짜당 1회만 전달을 보장한다 — 이게 없으면
  블록이 3번째 질문에서 조기종료되고 4번째 질문이 "집중학습 이후 정상 복습" 분기로 빠지면서 같은 세션에서
  FSRS가 2번 불리는 버그가 있었다(아래 버그 3 참조).
- 조기종료: 연속 정답 3회(`earlyExitConsecutiveSuccesses`)면 최소노출(1회) 이상일 때 즉시 종료.
- 어려운 단어 연장: `maxExposuresHint`(17)는 하드 상한이 아니라 소프트 힌트 — 연속 실패 중이면 초과해도
  계속 `extended_for_difficulty`로 유지한다.
- "이미 아는 단어" 진단 스킵: `diagnosticSkip()`으로 집중학습 블록 자체를 건너뛰고 `recall_ready`로 승격.

## 3. 7개 다차원 숙련도 (`src/masteryTracker.ts`)

recognition / active_recall / spelling / listening / contextual_usage / collocation_chunk /
semantic_distinction 7개를 완전히 독립적으로 추적한다. 상태는 4단계로 구분한다:

| 상태 | 의미 |
|---|---|
| `unavailable` | 이 단어에 이 능력을 측정할 콘텐츠 자체가 없음 |
| `insufficient_data` | 콘텐츠는 있으나 평가 횟수 < 5 |
| `low_confidence` | 평가 충분하나 변동성 높음 |
| `confident` | 평가 충분 + 안정적 |

`unavailable`과 `insufficient_data`는 절대 "확신 있는 0%"로 보고하지 않는다. 정답 여부는 인식/인출 능력의
대리 지표일 뿐 자유 영작/회화 능력을 직접 측정하지 않는다는 문구를 `FREE_PRODUCTION_DISCLAIMER`로 코드에
명시했다.

## 4. 결과 평가 매핑 (`src/ratingPolicy.ts`)

| 입력 상태 | FSRS rating |
|---|---|
| 오답/건너뜀 | Again (항상) |
| 재시도/힌트 사용 후 정답 | Hard 상한 (독립적 성공 아님) |
| MCQ 단독 정답 | Good 상한 (Easy로 절대 승급 안 됨) |
| 비-MCQ + 응답시간 충분한 이력(≥5개) + p50 이하로 빠름 | Easy |
| 자기평가(self_rating) 제공 | auto-rating과 self-rating 중 **더 보수적인(낮은) 쪽** 채택 |

응답시간은 충분한 이력이 쌓이기 전까지는 신호로 쓰지 않고(기본 Good), 느린 응답 자체를 실패의 증거로
쓰지 않는다(느려도 정답이면 최소 Hard는 보장).

## 5. 개인별 방향성 혼동 그래프 (`src/confusionGraph.ts`)

`complement→compliment`와 `compliment→complement`를 별개 엣지로 저장한다 (`edgeId = studied->wrong::kind`).
종류는 spelling/semantic/pronunciation/inflection 4가지로 구분한다.

예시 동작: `complement`를 쓰다가 `compliment`를 오답으로 3번 선택하면 intensity가 0→0.3→0.6→0.9로
누적되고 `intensiveFocusActive=true`가 된다. 이후 올바른 구분을 2회 연속(`intensityDecayOnSuccessStreak`)
성공하면 intensity가 -0.4씩 내려가 0.1이 되고 `intensiveFocusActive=false`로 꺼진다 — 혼동이 해소됐다고
판단되면 집중 노출을 자동으로 멈춘다.

트리거 조건은 "연속 2회 동일유형 오답" vs "최근 5개 중 3개 오답" 두 가지를 하드코딩하지 않고
`evaluateTriggers()`로 둘 다 계산해 비교 가능하게 했다 — 어느 쪽이 더 나은지는 아직 실험적 미결정 사항.

## 6. 적응형 문제유형 가중치 (`src/adaptivePractice.ts`)

사용자가 제공한 능력별 가중치 표(신규/학습중/숙련 3단계)는 **능력(ability) 가중치**이지 유형(type) 비율
목표가 아니다. `ability_question_type_mapping`으로 능력→유형을 매핑한 뒤, 능력 가중치를 매핑된 유형 수로
균등 분배하고, 저숙련 boost / 미평가 탐색 floor / 혼동 boost / 최근 과다노출 감쇠를 적용한다.

**처리 순서가 중요하다**: 준비도 미달/콘텐츠 없음으로 제외된 유형을 **먼저** 걸러내고, 그 다음 남은
유형만으로 합이 1이 되도록 재정규화한다 — 반대로 하면 제외된 유형이 확률 질량을 계속 "쓰고" 있는 셈이 된다.

## 7. 76.7% 반복률 재정의

Stage10이 보고한 76.7%는 **단일 단어 x 40회 연속 생성** 조건에서 측정된 수치였다(다단어 interleave 없음).
같은 정의를 2,000회 다단어 interleaved 조건으로 재측정하면 어떤 전략을 쓰든 "전체 반복률"(키가 2회 이상
등장)은 1.0에 수렴한다 — 이는 전략 품질이 아니라 **draw 수 / 키 공간 비율**이 만드는 수학적 필연이다
(200개 키 공간에 2,000회 뽑으면 평균 10회/키).

실제로 전략 품질이 드러나는 지표는 **연속 반복률**(바로 다음 문제가 같은 단어/유형인 비율)이다:

| 전략 | sameWordRate | sameTypeRate |
|---|---:|---:|
| fully_random | 0.0205 | 0.2555 |
| stage10_baseline | 0 | 0.234 |
| recent_dedup_only | 0 | 0.2555 |
| ability_weighted_only | 0.042 | 0.426 |
| ability_weighted_plus_dedup | 0 | 0.426 |

**정직하게 보고할 한계**: 이번에 구현한 능력기반 가중치 전략은 가중치가 소수 유형에 쏠리면서 recency
dedup을 "단어"에만 적용하고 "유형"에는 적용하지 않아 `sameTypeRate`가 오히려 악화됐다(0.234→0.426).
능력기반 가중치는 단어뿐 아니라 유형 차원에도 recency dedup을 같이 적용해야 한다 — 다음 단계 개선사항으로
남겨둔다(과장 없이 실측 그대로 보고).

## 8. 6개 가상학습자 시뮬레이션

실제 사람 학습 효과 데이터가 아니라 **소프트웨어 동작 테스트**다 — 상관관계/정답률은
`simulateCorrectness()`가 persona별 baseAccuracy+learningRate로 합성한 것이지, 실제 학습 효과 증거가
아니다. `FixedClock`으로 실제 대기 없이 30일/90일을 즉시 진행했다.

| Persona | 설명 | 90일 총 문제수 | 90일 신규단어 | 90일 종료시 평균 retrievability | 스킵한 날 |
|---|---|---:|---:|---:|---:|
| A | 대부분의 단어를 이미 아는 학습자 | 281 | 50 | 0.9788 | 2 |
| B | 평균적인 중상급 학습자 | 485 | 50 | 0.9650 | 8 |
| C | 의미는 알지만 활용에 약한 학습자 | 473 | 50 | 0.9709 | 11 |
| D | 철자 혼동이 심한 학습자 | 582 | 50 | 0.9690 | 9 |
| E | 신규 단어 기억에 어려움을 겪는 학습자 | 836 | 50 | 0.9631 | 12 |
| F | 며칠 동안 학습하지 않는 학습자 | 547 | 50 | 0.9615 | 35 |

(전체 숫자는 `output/learner_profile_comparison.csv`, 일별 세부는 `output/simulation_90days.csv`.)

30일 시점 집계(`output/simulation_30days.csv`):

| Persona | 30일 문제수 | 조기종료 | 집중학습 반복 |
|---|---:|---:|---:|
| A | 225 | 40 | 63 |
| B | 317 | 21 | 117 |
| C | 296 | 29 | 115 |
| D | 405 | 21 | 202 |
| E | 386 | 8 | 148 |
| F | 348 | 15 | 139 |

**해석**: Persona A(대부분 이미 아는 단어)는 조기종료가 40회로 가장 많고 90일 누적 문제수가 281개로
가장 적다 — 이미 아는 단어에 대해 시스템이 실제로 노출을 줄인다는 신호. Persona E(신규 단어 암기가
어려움)는 조기종료가 8회로 가장 적고 문제수는 836개로 가장 많다 — 어려운 단어에 대해 노출이 자연스럽게
늘어난다는 신호. 다만 이는 **시뮬레이션 설계가 의도대로 작동함을 보여줄 뿐, 실제 학습 효과 개선의 증거는
아니다.**

### 하루 건너뜀 처리 예시 (Persona F, 90일차 기준 6일차)

```
5일차: questionsAsked=30, reviewBacklog=0
6일차: skipped=true, questionsAsked=0, reviewBacklog=3   <- 그 날 누적된 복습 3건
7일차: questionsAsked=30, reviewBacklog=0                 <- 다음날 정상 재개, 밀린 양 강제 추가 안 함
```

미달 목표를 다음날로 강제 이월하지 않는다 — 7일차는 그냥 평소대로 30문제를 진행했고, 6일차에 쌓인
3건의 복습만 자연스럽게 overdue 그룹에 합류했다(패널티성 "빚"으로 쌓이지 않음).

### 조기종료 예시

`earlyExitConsecutiveSuccesses=3`, `minExposures=1` 설정상, 기본 4회 노출을 다 채우기 전에 연속 정답
3회만 나오면 즉시 `early_exit`로 완료 처리된다(`src/intensiveLearning.test.ts`에서 고정 검증). Persona A
는 30일간 40회의 조기종료가 발생했다 — 평균적으로 신규 단어 50개 중 상당수가 4회를 채우지 않고 끝났다는
뜻이다.

## 9. 발견하고 수정한 버그

1. **`ts-fsrs` named type import 실패**: `Card`/`RecordLog`는 패키지가 이름으로 export하지 않음(내부
   `.d.mts`에 `export` 키워드 없이 선언됨) — `ReturnType<typeof ...>`로 구조적으로 유도해 해결.
2. **`FsrsRating`이 `Rating.Manual(0)`까지 허용해 `tsc` 에러**: `.next()`는 1~4만 받음 — 타입을
   `Again|Hard|Good|Easy`로 좁혀 해결.
3. **집중학습 블록 완료 직후 같은 세션 4번째 호출이 FSRS를 중복 호출**: 블록이 3번째 질문에서
   `completed=true`가 되면 4번째 호출이 "집중학습 이후 정상 복습" 분기로 빠지면서 무조건 전달 — 같은
   단어의 단기 반복이 장기 기억 안정성을 과대평가시키는 결과. `lastForwardedDateByWord`(UTC 날짜 키)로
   날짜당 1회 전달을 양쪽 분기 모두에 적용해 해결. 테스트: `learningOrchestrator.test.ts` "only forwards
   the first success..."
4. **`confusionGraph.ts`의 객체 직접 변형(mutation) 버그**: `recordConfusion`/
   `recordSuccessfulDiscrimination`이 맵에 이미 저장된 `ConfusionEdge` 객체의 필드를 직접 변경한 뒤
   `.set()`하고 있어서, 테스트의 "before" 스냅샷이 실제로는 같은 객체에 대한 참조라 이후 호출에 따라
   같이 바뀌는 문제가 있었다(`0.4999999999999999 < 0.4999999999999999` 같은 자기모순 실패로 발견).
   두 함수 모두 spread로 새 객체를 만들어 `.set()`하도록 재작성 — `masteryTracker.ts`/
   `intensiveLearning.ts`가 이미 쓰던 불변 패턴에 맞춤.
5. **`reviewQueue.test.ts` 최소 간격 테스트의 설계 결함**(버그 아님): 서로 다른 단어가 1개뿐인 상태에서
   `minSpacingBetweenSameWord=2`를 만족시키는 것은 수학적으로 불가능한데 테스트가 이를 요구하고 있었다.
   `applyMinSpacing()`의 "불가능하면 그냥 배치" fallback이 올바르게 동작한 것이었으므로, 테스트를
   이 엣지 케이스를 인정하도록(단어 1개 시 배치는 허용, 단어 4개 이상 시 간격 보장 확인) 재작성.

## 10. 산출물

```
stage11/
├── README.md, package.json, package-lock.json, tsconfig.json
├── config/
│   ├── learningPolicy.json   (FSRS/집중학습/평가매핑/능력가중치/혼동그래프/큐 설정 전부)
│   └── masteryPolicy.json
├── src/
│   ├── types.ts, rng.ts
│   ├── fsrsAdapter.ts, ratingPolicy.ts, intensiveLearning.ts, masteryTracker.ts,
│   │   confusionGraph.ts, adaptivePractice.ts, reviewQueue.ts, storageInterface.ts,
│   │   learningOrchestrator.ts
│   ├── validate.ts          (16개 자동 검증 + 1개 정성 측정)
│   ├── storageReport.ts     (빌드/의존성/영속 state 용량 측정)
│   ├── simulation/ (virtualLearners.ts, run.ts, diversityComparison.ts)
│   └── __tests__/ (8개 파일, 35개 단위테스트)
└── output/
    ├── simulation_30days.csv, simulation_90days.csv, learner_profile_comparison.csv
    ├── question_diversity_report.json
    ├── storage_report.json
    └── validation_report.json
```

## 11. 테스트/검증 결과

- `npm test`: **8개 파일, 35/35 테스트 통과**
- `npm run validate`: **16개 자동 검증 전부 0건** (`output/validation_report.json`, `pass: true`)
- `npm run storage-report`: Beta600 규모(600단어) 1인 영속 state 추정 **JSON 약 1.32MB, gzip 약 24.4KB**;
  Stage11 빌드 산출물(`dist/`) 약 115KB; `ts-fsrs` 의존성 설치 크기 약 828KB.

## 12. 실제 사용자 검증이 필요한 항목

- 6개 persona의 정답률 합성 공식(`baseAccuracy + learningRate × reviews`)이 실제 인간 학습 곡선과
  얼마나 비슷한지 — 지금은 순수 가정.
- `ratingPolicy.ts`의 보수적 캡(MCQ→Good 상한 등)이 실제로 FSRS 복습 간격을 과도하게 짧게 만들지,
  적절한지는 실사용 데이터 없이는 모름.
- 혼동그래프 트리거 조건("연속 2회" vs "5개 중 3개")의 실제 효과 차이.
- 능력기반 가중치의 `sameTypeRate` 악화 문제(위 7절)를 유형 차원 recency dedup으로 고친 뒤 재측정 필요.
- `firstDayExposures=4`, `earlyExitConsecutiveSuccesses=3` 등 집중학습 기본값이 실제 기억 정착에
  적절한지는 실사용자 리텐션 데이터로만 검증 가능.

## 13. Stage12 연결 지점

이번 단계는 **개별 아이템 선택**(어떤 단어, 어떤 유형을 지금 낼지)까지만 구현했다. 아직 구현하지 않은
것: 풀/챕터/웨이브 단위 커리큘럼 시퀀싱. `src/reviewQueue.ts`의 `buildSessionQueue()`가 반환하는
`QueueItem[]`을 Stage12가 상위 커리큘럼 레이어에서 그대로 소비할 수 있도록, 큐 아이템에 이미 `group`
(7개 우선순위 그룹)과 `priorityScore`를 실어뒀다 — Stage12는 이 큐 위에 "오늘은 챕터 3의 웨이브 2를
우선한다" 같은 상위 제약을 추가로 걸기만 하면 된다.
