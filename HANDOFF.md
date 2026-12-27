# NativeLex 개발 Handoff

> 작성 시점 기준 스냅샷. 새 Claude Code 세션이 이전 대화 없이 이어받기 위한 문서.
> 주의: 이 저장소 밖에 있는 `~/Downloads/CLAUDE.md`(LifeQuest 스펙)는 **완전히 다른 프로젝트**이며
> NativeLex와 무관하다. 혼동하지 말 것.

## 0. 한 줄 요약

오프라인 우선 영어 어휘 학습 앱. 콘텐츠 파이프라인(stage4~10, Python/TS, 사전·코퍼스 기반 규칙
생성) + 의미 보강/고급 문제 생성(stage14) + 학습 엔진(FSRS/스트릭/숙련도: stage11~12) + UI(stage13,
SwiftUI 아님, TypeScript/Vite 웹앱). Pilot50(50단어) 콘텐츠로 전 구간 동작 확인됨. 생성형 AI는
**콘텐츠 저작 단계에서만, 오프라인으로** 쓰였고 런타임에는 전혀 호출되지 않는다.

## 빌드/테스트 명령 (자주 씀)

```bash
# stage10 (콘텐츠 원본 + 12종 기본 문제 생성기 팩토리)
cd stage10 && npm test && npm run build

# stage14 (의미 보강 데이터 + sense-locked 고급 문제 생성기 9종 + 숙련도/아티클 도메인)
cd stage14 && npx tsc --noEmit && npx vitest run

# stage13 (실제 웹앱 UI, 위 둘을 상대경로로 직접 import)
cd stage13 && npx tsc --noEmit && npx vitest run && npm run build
npm run e2e        # 스모크
npm run e2e:12day  # 웨이브 1개(12레슨) 풀 사이클 + 리플레이 + 다음 웨이브/챕터 전환

# stage14 config 소스 수정 후 반드시 재실행 (stage13/public/config로 복사됨)
cd stage13 && node scripts/prepare_assets.mjs
```

---

## 1. 현재까지 구현한 기능

### 콘텐츠 파이프라인 (stage4~10, 대부분 Python, 수정 거의 없음/안정)
- stage4~9: 사전(Kaikki/WordNet/CMUdict)·코퍼스(Tatoeba 등) 기반 단어·예문·연어·혼동어 추출. 전부
  규칙/통계 기반, AI 미사용.
- stage10: `data/pilot50_bundle.json` (Card/DataBundle 포맷) + 12종 결정론적 문제 생성기
  (`src/generators/*.ts`, `GENERATORS` 레코드) + 팩토리(`questionFactory.ts`) + 판정/피드백
  (`answerEvaluator.ts`/`feedbackEngine.ts`) + readiness 게이팅(`readinessPolicy.ts`). 이 레이어의
  질문은 항상 `senseId: 'candidate'` (단어 레벨, sense 미확정).

### 의미 보강 + 고급 생성기 (stage14, 가장 활발히 바뀌는 레이어)
- `data/enrichment/*.json` (배치 파일 7개, **Pilot50 50/50 단어 전부 enrichment 완료**): 각 sense별
  `coreGlossShort/register/connotation/tone/nuance/naturalCollocations/contextExamples/
  synonymDiscriminations/collocationDiscriminations`. AI는 이 JSON을 오프라인으로 만드는 데만
  관여 (`scripts/auto_enrich.py`), 런타임엔 안 쓰임.
- `src/generators/` — sense-locked 생성기 9종. 전부 `(headwordId, spelling, sense: EnrichedSense,
  card, seed) => GeneratedQuestion | null` 시그니처:
  - `senseDefinitionToWord.ts`, `senseContextBlank.ts` — sense별 직접 인출/문맥 빈칸
  - `synonymDiscrimination.ts`, `discriminationScenario.ts`(register/impression choice) — 유의어 변별
  - `collocationDiscrimination.ts` — 연어/전치사 구(句) 전체를 빈칸 MCQ로
  - `senseCollocationRecall.ts` — 저작된 연어를 타이핑으로 회상(첫 글자 힌트)
  - **`collocationRecallCorpus.ts`** (이번 세션 신규) — `senseCollocationRecall`의 2차 전략. 원시
    코퍼스 연어 통계(PMI 유사 logdice, `confidence==='high'`)에서 뽑되 verb_dobj 패턴(대명사
    오분석 노이즈, 예: "arrest he")은 전부 제외하고 5개 안전 POS 패턴만 사용.
  - **`prepositionBlank.ts`** (이번 세션 신규) — `collocationDiscriminations`의 전치사 하나만 빈칸
    처리하는 4지선다.
  - **`errorFixChoice.ts`** (이번 세션 신규) — 실제 원문 vs 단어 1개 치환한 오문, 2지선다로
    "자연스러운 쪽 고르기".
  - **`spanValidator.ts` / `collocationDiff.ts`** (이번 세션 신규) — 공용 유틸(아래 2절 참고).
- `src/mastery/` — sense 단위(headwordId+senseId) `GraduationState` 4신호(직접 인출/지연 회상
  D+3·D+7/심화 2종/유효 스트릭 3) 판정. 설정: `config/masterySignals.json`.
- `src/lessonWave/` — 12레슨 고정 웨이브의 레슨별 슬롯 배정(`slotAssignment.ts`), 레슨 단계
  판정(`lessonPacing.ts`, pool 소진 기반), 교차 웨이브 복습 후보(`crossWaveReview.ts`), 노출
  우선순위(`exposurePriority.ts`).
- `src/articles/` — 아티클 잠금/해금, 단어 하이라이트, 저장.

### 학습 엔진 (stage11~12)
- stage11: FSRS 어댑터, 적응형 연습, 혼동 그래프, 집중학습(intensive). AI/수동 과장 없음.
- stage12: Chapter→Wave 커리큘럼 도메인(`curriculum.ts`), 세션 타이머, My Lexicon(단어장),
  콘텐츠 번들 로더.

### UI (stage13, 실제 서비스되는 웹앱)
- `src/ui/views/study.ts` — 핵심 학습 화면. 챕터(22단어 고정)→웨이브(12레슨 고정)→레슨(슬롯 10개)
  구조. 레슨 1은 신규 단어 4개 도입, 이후 레슨당 2개씩, **pool이 다 소진되면** review_only 전환
  (고정 레슨 번호 기준 아님).
  - 슬롯 구성: `context_intro`(신규 단어 인지 확인 1회) / `deepening_discrimination`(4 서브타입:
    nuance, novel_sentence, synonym_discrimination, collocation_discrimination — 마지막 서브타입은
    이번 세션에서 3개 경쟁 전략으로 확장) / `conditional_production`(슬롯10, 타이핑 전용,
    sense-locked) / `cumulative_review`(3원천: 직전 레슨/약점/장기-오답).
  - 레슨 실패 시(정답률 50% 이하) 웨이브 카운터는 보류되지만 이미 일어난 학습 신호(졸업
    이벤트/단어장 저장 등)는 보존.
  - 틀리거나 skip한 문항은 레슨 끝에 1회 재출제.
  - 레슨 음성 재생(`icons.js`+TTS), 레슨 자유 리플레이(`countsTowardWave: false`로 웨이브 카운트
    이중 적립 방지), "현재 웨이브 초기화" 버튼(`app.resetCurrentWave()` — WaveState 레코드 자체를
    삭제, FSRS/숙련도/Word Dex는 전혀 건드리지 않음).
- `src/ui/views/wordDex.ts` — 별도 저장 없이 GraduationState에서 실시간 파생되는 단어 도감.
- `src/ui/views/article.ts` — 아티클 뷰어, 단어 탭 저장 시 FSRS 복습 큐에도 등록.
- `src/engine/questionRuntime.ts` — stage10 factory/evaluator/feedback을 감싸는 실제 채점 경로.
  **어느 생성기(stage10 기본형이든 stage14 sense-locked이든) 질문이든 전부 이 경로로 동일하게
  채점/피드백** (answerMode 기반이라 생성기 출처를 안 가림).

---

## 2. 주요 설계 결정 및 반드시 유지해야 할 규칙

- **Sense Lock**: stage14의 모든 생성기는 `sense: EnrichedSense`를 필수 인자로 받고 결과에
  `senseId: sense.senseId`를 찍는다. `'candidate'` 절대 금지 (#176에서 확정). stage10 자체 12종만
  단어 레벨 `'candidate'`가 허용되며, 이건 구조적 한계라 바꾸지 않는다 — 대신 그 결과는
  숙련도의 `deepening_diversity` 신호에 아예 카운트되지 않는다(`'_word_level'` 버킷으로 격리).
- **심화 2종 교차 인정 금지** (#169로 확정, 재발 금지): 한 단어의 서로 다른 sense는 숙련도를
  절대 공유하지 않는다. "같은 단어니까"로 다른 sense의 성공을 끌어다 쓰면 안 됨.
- **복수 정답 금지가 최우선**: `SynonymDiscrimination.answerSafety.basis`가
  `register_or_frequency`/`speaker_intent_or_impression`이면 단일 정답 blank(`blankFillTest`)를
  만들지 않는다 — `registerChoice`/`impressionChoice` 프레이밍으로만. `collocationDiscriminations`는
  "유일하게 문법적으로 틀린" 경우만 저작하며(대부분의 명사/형용사 연어 조합은 저작 안 함 — 다른
  명사/형용사도 그냥 다른 정답일 뿐이라 복수정답 위험), 날조하지 않는다.
- **Span Validator** (이번 세션 신설, `stage14/src/generators/spanValidator.ts`):
  빈칸형 생성기는 빈칸 생성 직후 반드시 통과해야 함 — (a) 빈칸 슬라이스가 정답과 정확히 일치,
  (b) 정답이 문장의 다른 위치에 노출(누출)되지 않음. `collocationRecallCorpus`/`prepositionBlank`에
  적용됨. `errorFixChoice`는 빈칸이 없는(전체 문장이 정상적으로 보이는) 템플릿이라 적용 대상이
  아니고, span/정답 일치만 직접 체크한다.
- **verb_dobj 패턴은 연어 생성기에서 영구 금지**: 대명사가 목적어로 잘못 파싱된 통계 노이즈
  (`arrest he`, `affect he` 등, 실제 bundle에 22건 확인됨)가 이 패턴에서만 나온다. 연어 기반
  생성기가 원시 코퍼스 통계를 쓸 땐 반드시 `verb_prep/noun_prep/verb_particle/adj_noun/adv_adj` 5개
  POS 패턴만 화이트리스트로 허용한다.
- **config의 source of truth는 각 stage 폴더**: `stage14/config/*.json`,
  `stage11/config/*.json`, `stage12/config/*.json`이 원본이고 `stage13/public/config/*.json`은
  `stage13/scripts/prepare_assets.mjs`가 복사한 산출물이다. **원본 수정 후 반드시 스크립트
  재실행** — 안 하면 브라우저는 옛 설정을 본다.
- **stage10의 `QuestionType` union(`src/types.ts`)은 의도적으로 건드리지 않는다**: 이 union은
  `GENERATORS`/`MIN_READINESS` 같은 `Record<QuestionType, ...>` 완전성 요구와 묶여 있어서, 여기에
  새 타입을 추가하면 stage14 전용 타입들 때문에 stage10 자체 팩토리까지 더미 엔트리를 강제로
  채워야 한다. 대신 stage14 쪽에서 `questionType: '새타입' as unknown as
  GeneratedQuestion['questionType']` 캐스트로 우회하는 게 이 저장소의 확립된 관행이다
  (`collocation_discrimination`/`synonym_meaning_discrimination`/`collocation_recall`/
  `preposition_blank`/`error_fix_choice` 전부 이 방식).
- **Clock/UUID/Random은 항상 주입**: `stage10/src/rng.ts`의 `mulberry32(seed)` 기반. 같은 seed면
  같은 질문이 재현돼야 한다 — 테스트와 디버깅 전제.
- **SwiftData/도메인 분리 같은 개념이 이 저장소엔 적용 안 됨**: 여기는 TypeScript/Vite 웹앱이지
  SwiftUI/SwiftData 네이티브 앱이 아니다(혼동 금지, 0절 참고).
- **"캠페인/퀘스트/장비" 같은 게임화 개념은 이 저장소에 존재하지 않는다**: 실제 구현은
  Chapter(22단어 고정)→Wave(12레슨 고정)→Lesson(슬롯 10개) 구조뿐이다.

---

## 3. 수정한 파일과 핵심 코드 구조 (가장 최근 작업 기준)

### 이번 세션에서 새로 만든 파일
```
stage14/src/generators/spanValidator.ts          공용 Span Validator
stage14/src/generators/collocationDiff.ts         전치사 집합 + 1단어 diff 탐색 유틸
stage14/src/generators/collocationRecallCorpus.ts generateCollocationRecallFromCorpus (collocation_recall 2차 전략)
stage14/src/generators/prepositionBlank.ts        generatePrepositionBlank
stage14/src/generators/errorFixChoice.ts          generateErrorFixChoice
stage14/src/generators/__tests__/collocationRecallCorpus.test.ts  (3 tests)
stage14/src/generators/__tests__/prepositionBlank.test.ts        (3 tests)
stage14/src/generators/__tests__/errorFixChoice.test.ts          (3 tests)
```

### 이번 세션에서 수정한 파일
```
stage14/config/masterySignals.json
  deepening_types에 "preposition_blank", "error_fix_choice" 추가
stage13/public/config/masterySignals.json
  위 파일을 prepare_assets.mjs로 재동기화한 산출물 (수동 수정 금지, 스크립트로만)
stage13/src/ui/views/study.ts
  - import 3줄 추가 (generateCollocationRecallFromCorpus/generatePrepositionBlank/generateErrorFixChoice)
  - pickCollocationDiscriminationQuestion(): collocation_discrimination 슬롯의 전략 체인을
    generateCollocationDiscrimination ?? generatePrepositionBlank ?? generateErrorFixChoice 로 확장
  - pickSenseTargetedProductionQuestion(): 슬롯10 체인에 generateCollocationRecallFromCorpus를
    editorial 버전(generateSenseCollocationRecall) 바로 뒤에 끼워 넣음
  - pickSenseTargetedDeepeningQuestion(): collocationDiscriminations 보유 sense에 대해
    collocationCandidates 3종(위 3개 결과 타입)을 DeepeningCandidate로 추가 — "심화 2종" 다양성
    경쟁에 참여시킴
  - 슬롯 라벨(renderActiveSession 근처): preposition_blank/error_fix_choice 결과에 대해
    "Collocation -- preposition check" / "Collocation -- spot the natural one" 라벨 추가
```

### 전체 모듈 지도 (안정적, 참고용)
```
stage4~9    Python, 사전/코퍼스 추출 파이프라인 (거의 안 건드림)
stage10     Card/DataBundle 원본 + 12종 기본 생성기 + 팩토리/판정/피드백/readiness
stage11     FSRS 어댑터, 적응형 연습, 혼동 그래프, 집중학습
stage12     Chapter/Wave 커리큘럼 도메인, 세션 타이머, My Lexicon
stage14     sense 의미 보강 데이터 + sense-locked 생성기 9종 + 숙련도/아티클/레슨웨이브 도메인
stage13     실제 웹앱 (Vite+TS). study.ts가 stage10/11/12/14를 전부 상대경로 import해서 조립
```

### 테스트 파일 위치 관례
각 stage의 `src/**/__tests__/*.test.ts`. 실제 번들(`stage10/data/pilot50_bundle.json`)과
`loadAllEnrichment()`를 fixture로 직접 쓰는 패턴이 표준(목 데이터 거의 안 씀) — 새 생성기 테스트를
쓸 때 기존 `collocationDiscrimination.test.ts`/`senseCollocationRecall.test.ts`를 그대로 참고할 것.

---

## 4. 아직 해결하지 못한 문제

- **E2E `sentence_reassembly` 제출 버튼 간헐적 미동작**: 콘솔 에러 없음, 콘텐츠 무관, 비결정적
  재현. 여러 세션에 걸쳐 근본 원인을 Chromium 클릭 타이밍 + 실제 시스템 메모리 압박(장시간 세션
  중 `vm_stat` 여유 메모리 60MB대 관측)으로 결론지었음 — 제품 버그 아님. 재시도 예산만 넓혀서
  완화(10→20회, 3s→5s)했을 뿐 근본 해결은 아님.
- **"예문 장르 교차 활용"이 불가능**: `CardExample`(stage10/src/types.ts)에 장르 필드 자체가 없음.
  장르 메타데이터를 추가하려면 stage6/7 Python 파이프라인부터 손대야 함.
- **"예문 부족시 전체 코퍼스 추가 검색"이 런타임에서 불가능**: TS 런타임은
  `card.usage.examples`(이미 선별된 부분집합)만 갖고 있고, 전체 코퍼스는 Python/SQLite
  (stage6/7)에만 있음 — 브라우저 번들에 포함 안 됨.
- **"이미 사용된 예문/유형 회피" 추적 메커니즘 없음**: stage10의 `QuestionHistory`는 stage10 자체
  팩토리 경로(`questionRuntime.ts`)에만 연결돼 있고, stage14의 sense-locked 생성기들은 study.ts에서
  직접 호출돼 이 history를 전혀 참조하지 않는다. 매번 결정론적으로 같은(첫 번째 매치) 후보를 고름.
- **`collocation_discrimination` 자체가 `masterySignals.json`의 `deepening_types`에 없음**:
  이번 세션에서 `preposition_blank`/`error_fix_choice`는 추가했지만, 기존부터 있던
  `collocation_discrimination`은 원래부터 누락돼 있었다 — 의도적 제외인지 단순 누락인지 코드/커밋
  이력만으론 불명확. 손대지 않고 그대로 뒀음.
- **`stage14/src/simulation/run.ts`와 `fulfillmentReport.ts`가 이번 세션에 추가한 3개 생성기를
  모른다**: 둘 다 study.ts와 별개로 생성기 체인을 자체 복제해 둔 리포트/시뮬레이션 스크립트라,
  실제 앱 동작엔 영향 없지만 이 스크립트들이 뽑는 "fulfillment rate" 수치는 새 생성기를 반영하지
  못해 실제보다 낮게(stale) 나올 수 있음.
- **Task 트래커 `#138` "Stage14: expand enrichment to additional Pilot50 words"가 pending으로
  남아있지만, 실측 확인 결과 `data/enrichment/*.json` 7개 배치 파일에 Pilot50 50단어 전부 이미
  enrichment 완료돼 있음** — 트래커가 stale일 가능성이 높음. 재검증 후 정리 필요.

## 5. 다음 작업 순서 (제안, 우선순위 순)

1. `collocation_discrimination`이 `deepening_types`에서 빠진 게 의도인지 버그인지 확인 →
   버그면 추가.
2. `stage14/src/simulation/run.ts` / `fulfillmentReport.ts`에 `collocationRecallCorpus` /
   `prepositionBlank` / `errorFixChoice`를 실제 study.ts와 같은 체인 순서로 반영해서 fulfillment
   리포트를 다시 뽑는다.
3. Task `#138` 재검증 — 실제로 50/50 enrichment 끝났으면 트래커 정리.
4. (여유 있으면) sense-locked 생성기 레이어에 "최근 사용한 예문/문제유형" 회피 로직을 넣으려면
   어디에 상태를 둘지부터 설계 필요 — `session`(study.ts의 레슨 단위 휘발성 상태)에 둘지,
   `app`(영속 상태)에 둘지가 핵심 결정 포인트.
5. E2E `sentence_reassembly` 플레이크: 재시도 예산 늘리는 미봉책 말고, Playwright 자체의 클릭
   안정화 옵션(`actionTimeout`, 별도 격리된 브라우저 컨텍스트) 검토.

## 6. 기존에 실패했던 접근 방식 (반복 금지)

- **원시 코퍼스 연어 통계를 필터 없이 그대로 연어 질문에 사용** → `verb_dobj` 패턴에서 대명사가
  목적어로 오분석된 비문법적 질문 다수 생성(`arrest he` 등) → editorial
  `naturalCollocations`로 1차 교체(#176), 이번 세션에서 원시 통계를 다시 쓸 땐 POS 패턴
  화이트리스트로 `verb_dobj` 명시적 배제.
- **심화 다양성(2종)을 "단어" 레벨로 추적** → stage10 생성기들이 sense를 일관되게 못 태깅해서
  (`'candidate'`) 서로 다른 sense의 성공이 섞여 카운트되는 버그 → sense 레벨(headwordId+senseId)
  로 재구축(#153), 교차 인정 명시적 금지(#169)로 재발 방지.
- **`currentChapterIndex`를 "마지막으로 완료된 웨이브의 챕터+1"로 단순 전진** → 작은 custom wave
  target을 쓰면 챕터에 단어가 남았는데도 건너뛰는 버그 재현됨 → `isChapterComplete`로 챕터 0부터
  전수 검사하는 방식으로 교체.
- **"현재 웨이브 초기화"를 WaveState를 `'abandoned'`로 마킹만 하는 방식으로 구현하려 함** →
  `candidateHeadwordIds`가 여전히 "이미 배정됨"으로 집계돼 새 웨이브가 같은 단어를 다시 못 받는
  버그 → 레코드 자체를 배열에서 **삭제**하는 방식으로 교체.
- **레슨 단계 전환(신규 도입→복습 전용)을 고정된 날짜/레슨 번호(예: "11일차부터")로 하드코딩** →
  custom wave target을 쓰면 전환 시점이 실제 pool 크기와 안 맞음 → pool 소진 여부
  (`hasUnintroducedWords`) 기반 판정으로 교체.
- **"일차(day)" 개념을 레슨과 별도로 유지하면서 양쪽을 다 계산** → 사용자가 "일차 폐지, 레슨
  기준으로 통일"을 명시적으로 요구 → day→lesson 전면 리네임(파일명/타입명/함수명/UI 문구까지
  전부) 완료.

## 7. 테스트 결과 (이번 세션 마지막 검증 시점)

| 범위 | 명령 | 결과 |
|---|---|---|
| stage14 타입체크 | `npx tsc --noEmit` | 통과 (출력 없음) |
| stage14 단위테스트 | `npx vitest run` | **19 files / 138 tests 전부 통과** (신규 3파일 9테스트 포함) |
| stage13 타입체크 | `npx tsc --noEmit` | 통과 (출력 없음) |
| stage13 단위테스트 | `npx vitest run` | **10 files / 52 tests 전부 통과** |
| stage13 프로덕션 빌드 | `npm run build` | 성공 (JS 175KB / gzip 52KB) |
| E2E (`npm run e2e`, `e2e:12day`) | - | 이번 세션에서는 재실행 안 함 — 직전 세션에서 12레슨 풀 사이클 clean run 다회 확인(간헐적 reassembly 플레이크 제외, 4절 참고) |

새 생성기 3개의 테스트는 전부 **실제 Pilot50 bundle + 실제 enrichment 데이터**를 fixture로 써서
돌렸고(목 데이터 아님), Sense Lock(`senseId !== 'candidate'`)·정답 비노출·verb_dobj 배제를 각각
직접 assert함.
