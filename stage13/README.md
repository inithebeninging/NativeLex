# NativeLex Stage 13 — Web App

Stage1~12와 `web/`(기존 배포 팩)은 전혀 수정하지 않았다. Stage9(데이터)·Stage10(실제 문제 생성/채점
엔진)·Stage11(FSRS/숙련도/혼동그래프)·Stage12(커리큘럼/My Lexicon)를 **상대 경로 import로 그대로
재사용**한다 — 복제·재구현 없음, 목업 없음. Vite(esbuild)가 cross-directory import를 rootDir 제약 없이
그대로 번들링함을 사전 실험으로 확인한 뒤 전체 구조를 설계했다.

## 실행

```bash
cd stage13
npm install
npm run prepare-assets   # Stage10 Pilot50 번들을 챕터별 청크로 분할 + Stage11/12 정책 JSON 복사
npm run dev              # http://localhost:5173
npm test                 # vitest, 4개 파일 21개 테스트
npm run build            # tsc --noEmit + vite build -> dist/
npm run e2e              # 실제 헤드리스 브라우저(Playwright)로 Pilot50 처음부터 끝까지 학습
npm run screenshots       # 화면 캡처 -> output/screenshots/
npm run validate          # 구조적 검증 -> output/validation_report.json
```

## 아키텍처 요점

- **Node 전용 로더만 새로 작성**: `engine/browserContentLoader.ts`(fetch 기반, Stage12 README가 예고한
  대로 Node fs 로더를 fetch로 교체), `engine/browserConfigLoader.ts`, `engine/lexiconPolicyLoader.ts`.
  나머지 엔진 로직(FSRS/채점/커리큘럼/렉시콘)은 Stage10~12의 실제 소스를 그대로 import한다.
- **`engine/questionRuntime.ts`**가 핵심 통합 지점: Stage10 `questionFactory`가 실제 문제를 생성하고,
  Stage12 `pickNextType`(능력 가중치)이 어떤 유형을 우선 시도할지 정하고, Stage10 `answerEvaluator`가
  실제 채점하고, 그 결과가 Stage11/12 `SessionOrchestrator.recordAnswer`로 들어가 FSRS/숙련도/혼동그래프를
  갱신한다. `self_assessment` 모드(받아쓰기가 너무 긴 문장)는 Stage10 evaluator가 항상 `correct:false`를
  반환하는 설계라서, 별도로 자기평가 1~4점을 직접 Stage11 rating 경로로 전달하는 `submitSelfRating()`을
  추가했다(Stage10/11 자체는 수정하지 않음).
- **FSRS 복원의 구조적 제약**: `LearningOrchestrator.fsrs`는 readonly이고 `FsrsStore.fromJSON`은 새
  인스턴스를 반환하는 정적 팩토리라, 이미 생성된 orchestrator에 저장된 카드 상태를 주입할 공개 API가
  없다. Stage11을 고치는 대신 `storage/persistence.ts`에서 **딱 한 번, 주석으로 명시한** 통제된 캐스트로
  교체한다. 복원 후 FSRS reps/mastery/confusion/중복이벤트 거부가 전부 원본과 일치함을 테스트로 확인했다
  (`persistence.test.ts`).
- **콘텐츠 분할**: Pilot50 번들(5.4MB)을 챕터 5개(100KB~2.4MB)로 쪼개 `public/data/pilot50/`에
  저장하고, 학습자가 도달한 챕터까지만 fetch한다(+ 다음 챕터 백그라운드 prefetch). `manifest.json`의
  `contentVersion`으로 캐시 갱신을 추적한다.

## 1. 구현 기능

Home / Study(Chapter→Wave→Lesson, 실제 문제 10종 랜더링, 실제 채점, 계층형 피드백) / Review(전체 이력
FSRS 대기열, Daily와 분리) / My Lexicon(등록·검색·필터·다의어 확인 UI·연결/미연결 학습) / Settings(백업
export/import, 테마, 일일 목표, 계정/동기화 패널) / Wave 완료+Time Attack 해금(진도 게이트 아님, `LessonPlan`에
점수 필드 자체가 없어 구조적으로 보장) / 챕터 대복습 / PWA(manifest+SW+오프라인 쉘 캐시+콘텐츠
stale-while-revalidate) / IndexedDB 영속화 / Supabase 동기화 코드+스키마(로컬 모의 검증만, 아래 참고).

**미구현/보류**: Beta600(의도적으로 이번 빌드에서 제외, 지시사항의 "확정 보류"와 일치), Time Attack의
실제 타이머 UI(해금 상태와 진입점만 구현, 실제 타이머 화면은 다음 단계), 실제 Supabase 프로젝트 연동
검증(아래 참고).

## 2. UI 변경

기존 `web/dist`의 디자인 토큰(숲green #173f36 + 라임 #d9f29b, 종이 배경, Georgia+Manrope+DM Sans,
데스크톱 사이드바/모바일 하단탭)을 그대로 계승하고, 다크모드(`prefers-color-scheme` + 수동 토글)를
추가했다. 솔리드 브랜드 배경(히어로·버튼·브랜드마크)은 테마와 무관하게 항상 짙은 숲green을 유지하도록
`--green`(테마 적응형 잉크)과 `--green-fill`(테마 불변 배경) 토큰을 분리했다 — 다크모드에서 밝은 민트
배경에 흰 글자가 깨지는 문제를 디자인 단계에서 미리 수정.

## 3. 화면 캡처

`output/screenshots/home.png`, `study-wave.png`, `study-question.png`, `study-feedback.png`,
`lexicon.png`, `settings.png`, `mobile-home.png` — 전부 **실제 프로덕션 빌드를 헤드리스 브라우저로 연
화면**의 캡처다(목업 디자인 이미지 아님).

## 4. 계정/동기화 실제 상태

- 코드: `src/sync/supabaseClient.ts`(이메일 매직링크 로그인, 선택 사항), `syncEngine.ts`(push/pull/충돌
  감지/게스트→계정 이전 로직, Supabase 타입에 의존하지 않는 순수 로직), `supabaseSyncTable.ts`(실제
  `@supabase/supabase-js` 연결). SQL: `supabase/migrations/0001_init.sql` — `learner_state` 테이블
  1개(사용자당 1행, FSRS/숙련도/웨이브/렉시콘 전체를 JSONB 1개로), RLS 4종(`auth.uid()=user_id`), trigger로
  `updated_at` 서버 강제 할당.
- **충돌 정책**: 전체 envelope 단위 낙관적 동시성 제어(클라이언트가 마지막으로 pull한 `updated_at`을
  push 조건으로 제시, 불일치 시 거부). 필드 단위 CRDT 병합이 아니라 "전체 블롭 단위 last-write-wins +
  충돌 거부"임을 명시한다 — 두 기기가 동기화 사이에 각자 수정하면 거부된 쪽의 변경이 유실될 수 있다는
  것이 이 설계의 정직한 한계다.
- **검증 상태**: 이 환경에는 실제 Supabase 프로젝트 자격증명이 없다. `.env.example`만 제공했고,
  `src/__tests__/syncEngine.test.ts`(7개)에서 **로컬 인메모리 모의 테이블**로 push/pull/충돌감지(기기A
  먼저 쓰고 기기B가 오래된 버전으로 쓰려 하면 거부되고 기기A의 값이 보존됨)/게스트 이전 로직을
  검증했다. **실제 Supabase 프로젝트에 연결해 동작을 확인하지는 못했다 — 이 부분은 "동기화 완료"로
  보고하지 않는다.**

## 5. PWA 상태

`public/manifest.webmanifest`(기존 아이콘 재사용), `public/sw.js` — 앱 쉘은 버전 캐시명(수동 범프,
표준 PWA 패턴), 콘텐츠 청크(`/data/`,`/config/`)는 stale-while-revalidate로 `contentVersion` 변경을
자동 반영. IndexedDB는 Cache Storage API와 완전히 별개 저장소라 SW 캐시 갱신이 학습 기록을 절대 건드리지
않음 — 구조적으로 보장됨(실수 방지 차원이 아니라). TTS는 `'speechSynthesis' in window`로 사전 감지해
미지원 기기에서 버튼을 비활성화하고 대체 안내를 보여준다(클릭 후 에러 대신).

## 6. 테스트 결과

- `npm test`: **4개 파일, 21/21 통과** (browserLoaders/persistence/questionRuntime/syncEngine).
- `npm run e2e`: **실제 헤드리스 Chromium으로 데스크톱+모바일 뷰포트 각각 Home→Study(웨이브
  시작→실제 문제 10개 풀이→레슨 완료)→My Lexicon(등록)→Review→Settings(테마 토글)→새로고침 후
  IndexedDB 영속 확인까지 전부 통과, 콘솔 에러 0건** (`output/e2e_report.json`).
- `npm run validate`: 6개 구조 검증 전부 0건 (`output/validation_report.json`).

## 7. 빌드 용량

`dist/`: JS 116.9KB(gzip 36.3KB) + CSS 15.0KB(gzip 3.9KB) + HTML 1.9KB — Stage10/11/12 엔진 전체와
`@supabase/supabase-js`, `ts-fsrs`를 포함한 수치. `public/data/`(Pilot50 5챕터) 5.2MB(최초 전체 학습
시 누적 다운로드량, 챕터 단위 분할 다운로드).

## 8. 발견한 버그 및 수정

1. **다크모드 솔리드 배경 대비 깨짐**: `--green`을 브랜드 배경과 적응형 잉크 색 양쪽에 재사용하려다
   다크모드에서 히어로 배너가 밝은 민트색이 되어 흰 글자가 안 보이는 문제 — `--green-fill`(테마 불변)과
   `--green`(테마 적응형)으로 분리해 해결 (3절 참고).
2. **`validate.ts` 자기참조 오탐 패턴 재확인**: Stage11/12에서 두 번 겪었던 "같은 파일 안에 쓰기
   호출과 금지 경로 문자열이 모두 있으면 오판"하는 정규식 함정을 Stage13 validate.ts 작성 시 처음부터
   줄 단위 검사로 설계해 사전에 피했다(재발 없음).
3. **`self_assessment` 채점 경로 누락**: 처음 `questionRuntime.ts`를 쓸 때 모든 답변을 `evaluateAnswer`
   한 경로로만 보냈는데, Stage10 evaluator가 `self_assessment` 모드에 대해 항상 `correct:false`를
   반환하는 설계임을 재확인하고 `submitSelfRating()` 경로를 별도로 추가했다(2절 참고) — e2e 테스트가
   `self_assessment` 문제를 실제로 만나 통과하는 것까지 확인.
4. 그 외 tsc/vitest 재작업 없음 — cross-stage import 호환성을 코드 작성 전 최소 재현 실험으로 먼저
   확인해두었기 때문.

## 9. 필요한 사용자 설정

- Supabase 동기화를 쓰려면: Supabase 프로젝트 생성 → `supabase/migrations/0001_init.sql` 적용 →
  `.env.example`을 `.env.local`로 복사해 `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` 채움(둘 다 공개
  가능한 anon 키 — service-role 키는 이 앱 어디에도 두지 않음) → 이메일 매직링크 로그인 허용 설정
  확인.
- PWA 설치: HTTPS로 배포 후 Safari/Chrome에서 홈 화면에 추가.

## 10. 남은 문제

- Beta600 미연결(의도적 보류).
- Time Attack 타이머 실제 UI 미구현(해금 로직/진입점만).
- Supabase 실제 프로젝트 연동 미검증(로컬 모의 테스트만, 4절 참고).
- Stage10 문제 프롬프트의 안내 문구가 한국어로 고정 출력됨(Stage10 자체 설계이며 Stage13에서 임의로
  바꾸지 않음 — "실제 엔진 결과를 변형하지 않는다"는 원칙을 "영어 중심 UI"보다 우선했다. UI 크롬(내비,
  버튼, 레이블)은 전부 영어).
- `supabase/migrations/0001_init.sql`을 실제 프로젝트에 적용해보지 않았다.

Stage13은 실제 배포(Vercel/Cloudflare 등)로 내보내지 않았고, 기존 `web/dist` 프로덕션 자산도 전혀
건드리지 않았다.
