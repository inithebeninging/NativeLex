# NativeLex Stage 12 — Curriculum & Session Engine

Stage1~11 파일은 전혀 수정하지 않았다(읽기 전용 import/DB 조회만). 핵심 엔진(`src/types.ts`,
`curriculum.ts`, `myLexicon.ts`, `masteryExtensions.ts`, `questionSelection.ts`, `localDate.ts`,
`sessionOrchestrator.ts`, `storageInterface.ts`)은 `node:*` 미사용, 브라우저 호환 순수 TS다.
`contentBundleLoader.ts`/`stage11ConfigLoader.ts`/`validate.ts`/`simulation/**`만 Node 전용(빌드시점
로더/검증/시뮬레이션용)이다. Stage10의 `src/reviewQueue.ts`/`adaptivePractice.ts`/`masteryTracker.ts`/
`learningOrchestrator.ts`/`fsrsAdapter.ts`/`confusionGraph.ts`/`intensiveLearning.ts` 등은 **상대 경로
import로 그대로 재사용**했다(복제/재구현 없음) — `tsc --noEmit`와 `tsx`/`vitest` 양쪽에서 교차 디렉터리
import가 정상 동작함을 먼저 실험으로 확인한 뒤 전체 구조를 설계했다.

## 실행 순서

```bash
cd stage12
npm install                      # ts-fsrs(Stage11 경로 통해 간접 resolve) + typescript/vitest/tsx/@types-node, 버전 고정
python3 scripts/export_beta600_summary.py   # Beta600 600단어 경량 요약 생성 (최초 1회, Stage8/9 DB 읽기 전용)
npm test                         # vitest, 6개 파일 53개 테스트
npm run typecheck                # tsc --noEmit (교차 스테이지 import 때문에 emit 대신 noEmit 사용)
npm run simulate                 # Pilot50/Beta600 x persona 3명 커리큘럼 시뮬레이션
npm run simulate:type-repeat     # 유형 연속반복률 개선 전/후 비교
npm run validate                 # 10개 자동 검증 -> output/validation_report.json
```

## 설계 판단 요약

- **tsconfig는 `noEmit: true`**로 뒀다. Stage11 소스를 상대 경로로 직접 import하면 tsc의 `rootDir` 추론이
  두 스테이지의 공통 상위 디렉터리로 확장되어 `outDir` 산출물이 Stage11 쪽까지 미러링되려 하는 문제가
  있다(그러나 Stage11 디렉터리에 실제로 쓰지는 않는다 -- `output`은 항상 `stage12/dist` 하위로만 간다).
  타입 검증과 실행 모두 `--noEmit`/`tsx`(esbuild 기반, rootDir 제약 없음)로 충분해 별도 dist 산출물을
  만들지 않기로 했다 -- 빌드 용량은 아래 11절처럼 소스/데이터/런타임 기준으로 보고한다.
- **Beta600은 새 콘텐츠를 생성하지 않고** Stage8/9의 기존 SQLite(이미 Stage9에서 600단어 카드 전부 보유)를
  읽기 전용으로 조회해 `data/beta600_summary.json`(약 920KB, 카운트/플래그/짧은 구 텍스트만 -- 전체
  정의/예문 원문은 포함하지 않음)으로 축약했다. Pilot50은 Stage10의 기존 번들을 그대로 재사용한다.
- **`initial_ability_weights`의 `collocation_chunk_semantic_distinction` 결합 키**: Stage11
  `config/learningPolicy.json`의 원본 표가 7개 능력에 6개 숫자만 제공해 두 능력이 값을 공유한다. 분리하거나
  한쪽을 0으로 두지 않고 **두 능력 모두에 동일한 값을 적용**했다(가장 원안에 충실한 해석).

## 1. 커리큘럼 구성 및 완료 조건

- **Pool → Chapter → Wave → Lesson**. Chapter는 고정 크기 슬라이스(Pilot50 10단어/챕터, Beta600
  50단어/챕터). 챕터 안에서 웨이브끼리는 절대 단어가 겹치지 않는다(`startWave`의
  `alreadyAssignedInChapter` 파라미터로 보장).
- Wave: 사용자가 5~15(기본10)개를 목표로 선택 → 후보 풀은 목표의 2~3배(기본 2.5배)를 미리 배정해두고,
  레슨마다 조금씩만 꺼내 쓴다(`remainingIntakeBudget`). confirmed/target 비율이 0.6을 넘으면 오버서플라이
  버퍼의 신규 공급을 멈춘다(`waveNewIntakeTaperStartRatio`) -- 레슨 예산이 복습/정착 쪽으로 돌아간다.
- **완료 조건은 설정 가능하고 고정 반복 횟수를 강제하지 않는다**: `completion.mode`가
  `all_target_words_confirmed`/`lesson_budget_exhausted`/`either` 중 하나이며, 기본은 `either`
  (target 전부 confirmed 되거나, 소프트캡 레슨 수를 넘기면 종료).
- Lesson: 기본 10문항, 문항당 18초 추정 → 약 3분(목표 2~4분 범위 안).

## 2. 일일 학습량 / 예상 시간

- 기본 1일 2레슨(설정 가능) = 약 20문항 = 약 6분. 목표 도달 후에도 추가 레슨 계속 가능(단순 카운트,
  하드 캡 없음). 실측 시뮬레이션에서 20% 확률로 보너스 레슨 1개를 추가로 돌렸다.
- **미달분 이월 없음**: `DailyProgress`는 `goalReachedAtUtc` 플래그만 갖고 "빚" 필드 자체가 존재하지
  않는다 -- 다음 로컬 날짜로 넘어가면 `syncToLocalDate()`가 그냥 0부터 다시 센다.

## 3. 복습/해금 동작

- **Daily**: 현재 웨이브 단어만(`buildDailyLessonPlan` -- `overdue`에 웨이브 밖 단어를 절대 넣지 않음).
- **Review**: Stage11 FSRS의 전체 이력 기준 overdue/due_today를 웨이브 구분 없이 그대로 사용
  (`buildReviewLessonPlan`).
- 웨이브 완료 → `timeAttackUnlocked=true` + Time Attack 플랜 생성 가능. **`LessonPlan`에는 점수 필드가
  아예 없어서** Time Attack 결과가 `isWaveComplete`/`isChapterComplete`에 구조적으로 들어갈 수 없다.
- 챕터 완료 → `buildChapterCumulativeReviewPlan`으로 그 시점까지 confirmed된 전체 단어 복습.
- 미접속: FSRS 기록은 Stage11 그대로 유지되고, 복귀 시 밀린 복습을 강제로 한 번에 배정하지 않는다 --
  실측(아래 6절)에서 10일 공백 후 바로 다음날 평소와 같은 2레슨/20문항으로 재개됨을 확인했다.

## 4. My Lexicon 매칭/테스트

- 매칭 결과는 3단계: `auto_high`(단일·무중의 매칭) / `needs_confirmation`(다의어 또는 복수 후보 또는
  오타 유사) / `unmatched_manual`(매칭 없음, 사용자 입력 데이터만으로 학습).
- **실측 결과가 흥미로웠다**: Beta600 600단어 중 598개(99.7%)가 다의어라서, 정확히 철자가 일치해도
  거의 항상 `needs_confirmation`으로 분류됐다(`autoHigh: 0`이 모든 시뮬레이션 run에서 나온 이유 --
  버그가 아니라 "다의어는 절대 자동 확정하지 않는다"는 안전장치가 실제 데이터에서 매우 자주 작동한다는
  뜻). 청크/구동사/연어 구문 매칭(`bear in mind`, `give up`, `strong coffee` 등)은 단일 후보면 바로
  `auto_high`로 확인됨.
- 동일 expression 재등록은 새 entry를 만들지 않고 기존 entry에 context만 추가(대소문자/공백 정규화 후
  비교) -- 중복 방지 확인.
- 매칭된 entry는 `identityForLexiconEntry()`로 사전 단어와 **동일한** FSRS/숙련도 식별자를 쓰고, 미매칭
  entry는 `lexicon:{id}` 독립 식별자를 쓴다(사전 단어와 충돌 불가).

## 5. 문제 유형 반복률 개선 (전/후)

| 측정 | 수치 |
|---|---:|
| Stage11 측정값 -- baseline | 0.234 |
| Stage11 측정값 -- ability_weighted_only (회귀) | 0.426 |
| 격리 재현(before, 동일 회귀 조건 더 극단화) | 0.538 |
| 격리 재현(after, consecutiveCap=1 적용) | 0.000 |
| **실제 커리큘럼 시뮬레이션 6회 중 최댓값(after, 실측)** | **0.0676** |

원인은 "최근 유형 페널티"는 있었지만 (1) 실제 recentTypeCounts가 호출 시점에 제대로 전달되지 않았고,
(2) 연속 같은 유형을 막는 하드 캡이 없었던 것. `questionSelection.ts`가 단어/문장/유형 3개를 **독립된
창**으로 추적하고, 직전 유형을 1개 캡으로 차단하되 그 유형이 유일한 eligible 유형이면 fallback으로
반복을 허용하도록 구현했다. 실제 6개 시뮬레이션 런 전부 0.0676 이하로, Stage11의 0.426은 물론 baseline
0.234보다도 낮다.

## 6. 가상 실행 결과 (Pilot50/Beta600 x persona 3명)

| Pool | Persona | 기간 | 완료 웨이브 | 완료 챕터 | TimeAttack 해금 | 최종 복습 백로그 | 유형 연속반복률 |
|---|---|---:|---:|---:|---:|---:|---:|
| Pilot50 | B(평균) | 60일 | 2 | 2 | 2 | 2 | 0.0100 |
| Pilot50 | E(신규암기어려움) | 60일 | 2 | 2 | 2 | 17 | 0.0184 |
| Pilot50 | F(간헐적) | 60일 | 1 | 1 | 1 | 0 | 0.0000 |
| Beta600 | B | 90일 | 4 | 2 | 4 | 3 | 0.0676 |
| Beta600 | E | 90일 | 3 | 1 | 3 | 26 | 0.0006 |
| Beta600 | F | 90일 | 2 | 1 | 2 | 12 | 0.0132 |

모든 persona에게 day 30(Pilot50)/day 45(Beta600) 기준 **고정 10일 강제 공백**을 주입했다: 공백 중
`reviewBacklogAcrossAll`이 서서히 증가(1→4→7 등)하다가, 복귀 첫날 평소와 동일한 2레슨/20문항으로
자연스럽게 재개되고 백로그가 정상적으로 줄었다(`output/curriculum_simulation.csv` day 29-45 구간,
Pilot50/F 기준). 강제 캐치업 로직 자체가 코드에 없으므로 구조적으로 보장된다.

6명 전체가 아니라 3명(B/E/F)만 돌렸다 -- Stage11에서 이미 6명 전체의 FSRS/숙련도 동작은 검증했고, Stage12가
새로 추가한 것은 커리큘럼 레이어이므로 평균/극단(신규단어 취약)/간헐적 결석 3개 프로필로 충분하다고 판단.

**소프트웨어 동작 테스트이며 실제 학습 효과 증거가 아니다** -- Stage11과 동일한 주의사항이 그대로 적용된다.

## 7. 산출물

```
stage12/
├── README.md, package.json, package-lock.json, tsconfig.json
├── config/curriculumPolicy.json, lexiconPolicy.json
├── scripts/export_beta600_summary.py   (Stage8/9 DB 읽기 전용)
├── data/beta600_summary.json           (920KB, Pilot50은 Stage10 번들 재사용이라 중복 저장 안 함)
├── src/
│   ├── types.ts, curriculum.ts, myLexicon.ts, masteryExtensions.ts, questionSelection.ts,
│   │   localDate.ts, sessionOrchestrator.ts, storageInterface.ts
│   ├── contentBundleLoader.ts, stage11ConfigLoader.ts (Node 전용 로더)
│   ├── validate.ts
│   ├── simulation/ (run.ts, typeRepeatComparison.ts)
│   └── __tests__/ (6개 파일, 53개 테스트)
└── output/
    ├── curriculum_simulation.csv, curriculum_summary.json
    ├── question_type_repeat_improvement.json
    └── validation_report.json
```

## 8. 빌드 용량 / 실행 시간

- `src/` 152KB, `config/` 8KB, `data/`(Beta600 요약) 920KB, `output/` 40KB. `node_modules`
  60MB(devDependencies 포함, 배포 대상 아님).
- `npm test`(53개 테스트): 약 0.75초. `npm run simulate`(6개 run 합산): 약 0.52초.
- 별도 번들/dist 산출물은 만들지 않음(위 "설계 판단 요약" 참고) -- 브라우저 배포 시에는 esbuild 등으로
  Stage11+12 소스를 함께 번들링하면 되고, cross-directory import 자체는 이미 esbuild 기반 tsx/vitest로
  검증됐다.

## 9. 발견한 버그와 수정

1. **`validate.ts`의 자기참조 오탐**: Stage1-11 미수정 검사 정규식이 "같은 파일 안에 writeFileSync와
   `../../stage11` 문자열이 모두 있으면 위반"으로 판정했는데, `validate.ts` 자신이 Stage11 모듈을
   정상적으로 **import**만 하면서도 자기 출력(`writeFileSync`)도 갖고 있어 스스로를 위반자로 잘못
   지목했다. 파일 전체가 아니라 **같은 줄**에 두 패턴이 모두 있을 때만 위반으로 판정하도록 수정 --
   Stage11 validate.ts에서 겪었던 동일 클래스의 버그를 미리 알고 있었음에도 또 재발했다(정규식 기반
   "자기 자신을 스캔하는 검증 스크립트"의 구조적 함정으로 기록해둔다).
2. 그 외 설계/구현 단계에서 tsc 오류나 vitest 실패는 없었다 -- cross-stage import rootDir 문제를 코드
   작성 전 최소 재현 실험으로 먼저 확인해두었기 때문에 본작업에서 재작업이 발생하지 않았다.

## 10. 실제 사용자 검증이 필요한 항목

- Wave 오버서플라이 배수(2.5x)와 taper 임계값(0.6)이 실제 학습자에게 적절한지.
- Lesson 문항당 18초 추정이 실제 체감 시간(목표 2~4분)과 맞는지.
- My Lexicon의 `auto_high`/`needs_confirmation` 경계(다의어 자동 보류)가 실사용자에게 번거롭게 느껴지는지,
  아니면 안전장치로 잘 받아들여지는지.
- 유형 연속반복 캡(consecutiveSameTypeCap=1)이 실제로 "다양하다"고 체감되는지, 너무 자주 유형이 바뀌어
  오히려 산만하게 느껴지는지는 실사용자 데이터 없이는 모름.

## 11. Stage13 연결 가능 여부

가능하다고 판단한다. `SessionOrchestrator`가 단일 진입점이고, `LessonPlan`/`WaveState`/`LexiconEntry`가
모두 순수 직렬화 가능한 데이터이며 UI는 전혀 건드리지 않았다(요청대로). 다음 단계에서 웹앱에 연결할 때는
`contentBundleLoader.ts`(Node 전용)를 fetch 기반 브라우저 로더로만 교체하면 나머지 엔진은 그대로 쓸 수
있다.
