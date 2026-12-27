# NativeLex 프로젝트 인수인계 문서

작성 기준: 2026-11-06
용도: 다른 ChatGPT 대화에 붙여넣어 기획 및 개발을 이어가기 위한 문서

## 0. 새 대화에 전달할 핵심 요청

나는 **NativeLex**라는 개인용 영어 어휘 학습 웹앱을 만들고 싶다. 원어민의 실제 영어 사용 빈도를 반영한 코퍼스 기반 어휘 목록을 구축하고, 단어의 뜻뿐 아니라 IPA 발음, 쉬운 영어식 발음 표기, 핵심 의미와 주변 의미 1~2개, 의미별 뉘앙스, 유의어 차이, 자연스러운 예문과 자주 쓰는 조합을 학습하고자 한다. 신조어와 인터넷 유행어는 필요 없다. 단어 데이터는 학술 코퍼스와 신뢰할 만한 사전을 기반으로 하고, AI가 학습 콘텐츠를 **미리 생성·검증·저장**하는 B 방식을 사용한다. 학습 중 실시간 AI API 호출은 기본적으로 하지 않는다. 가벼운 웹앱 V1부터 구현하자. 아래 기획과 제약을 기준으로 기능 명세, 데이터 수집·정제 방식, 데이터 구조, MVP 코드와 실행 방법을 구체화해 달라.

## 1. 프로젝트 목적 및 방향

- 프로젝트 이름(가칭): **NativeLex**.
- 원어민이 실제로 사용하는 미국 영어 어휘, 관용 표현(idioms), 구동사(phrasal verbs)를 근거 있는 순서로 학습.
- 단순 한국어 뜻 암기보다 **의미 이해 → 미묘한 어감 구분 → 문맥 속 활용 → 장기 기억**을 목표로 함.
- 인터넷 은어, 최신 밈, 신조어, 유행 표현은 주요 수집 대상에서 제외.
- 미국 영어 발음과 용례를 기본으로 하되, 연구에 따라 영국 영어 기반 자료도 보조로 활용 가능.
- 학습용 **개인 웹앱**부터 시작. 처음에는 서버와 로그인, 상용화, 복잡한 AI 채팅 기능을 넣지 않음.

## 2. 확인·검토 대상 학술 데이터

### A. SUBTLEX-US — 기본 어휘 빈도
- Brysbaert & New (2009), 미국 영화/TV 자막 기반 단어 빈도 자료.
- 약 5,100만 단어 토큰, 약 74,000개 단어 형태를 대상으로 한 자료로 알려져 있음(정확한 파일별 행 수는 실제 다운로드 후 확인).
- 사용 후보 지표: SUBTLWF(빈도), SUBTLCD(맥락 다양성).
- 활용형, 고유명사, 오탈자 등 정제가 필요. '원어민이 아는 고유 단어 수'와 원자료 행 수는 다름.
- 공식 출처: https://www.ugent.be/pp/experimentele-psychologie/en/research/documents/subtlexus

### B. COCA — 미국 영어 범용 빈도 보조 자료
- Corpus of Contemporary American English. 구어, 소설, 잡지, 신문, 학술 등 복수 장르 기반.
- **상위 5,000개 무료 빈도 목록**을 우선 활용하는 방향.
- 더 큰 단어 목록(예: 20,000/60,000)과 장르별 빈도 자료는 유료 또는 별도 조건이 있음.
- 공식 링크: https://www.wordfrequency.info/free.asp
- 전체 및 구매 안내: https://www.wordfrequency.info/coca.asp ; https://www.wordfrequency.info/purchase.asp
- 이전 대화에서 언급된 가격표는 구매 시 공식 사이트에서 **다시 확인**할 것. 학술용 자격과 재배포 라이선스도 반드시 직접 확인.
- SUBTLEX-US와 COCA는 코퍼스 구성이 다르므로 **원시 빈도 수치를 단순 합산하지 않음**. 별도 지표 또는 신중한 정규화/순위 융합 사용.

### C. PHaVE List — 핵심 구동사
- Garnier & Schmitt (2015), *The PHrasal VErb Pedagogical List*.
- 고빈도 구동사 약 150개와 학습 가치가 높은 주요 의미를 다루는 목록.
- COCA 기반 의미별 빈도 연구를 활용; 의미의 우선순위 학습에 적합.
- 논문: https://journals.sagepub.com/doi/10.1177/1362168814559798
- 자료 안내: https://globalaffairs.ucdavis.edu/iae/graduate/language-tips/high-frequency-phrasal-verbs

### D. 구동사 보조 검증
- Gardner & Davies (2007), *Pointing Out Frequent Phrasal Verbs: A Corpus-Based Analysis*.
- 영국 BNC 자료 기반 고빈도 구동사 분석. 미국 영어 PHaVE를 보완/교차 검토할 때 사용.
- https://eric.ed.gov/?id=EJ788007

### E. Idioms / 관용 표현
- Liu (2003), *The Most Frequently Used Spoken American English Idioms: A Corpus Analysis and Its Implications*. 미국 구어 표현 분석. 이 논문의 'idiom' 정의는 전통적인 비유적 관용구보다 넓을 수 있으므로 유형 구분 필요.
- Grant (2007), *In a Manner of Speaking: Assessing Frequent Spoken Figurative Idioms*. 비유적 관용구 연구.
- Miller (2019/2020) 학술 영어 관용구 관련 연구와 데이터 — 일상 표현보다는 보조 학습 자료.
- https://ojs.aut.ac.nz/wcdc/article/view/14
- https://data.mendeley.com/datasets/m3sw5hg5zs/3
- https://www.eapfoundation.com/vocab/academic/other/idioms/
- **중요:** 실제 논문/부록 원문과 사용 조건을 확보한 뒤 정확한 항목과 빈도를 추출할 것. 앞 대화에서 든 일부 표현은 설명용 예시이지 공식 순위 확인값이 아님.

### F. 사전/발음/용례
- 코퍼스는 **사용 빈도 근거**이며, 사전처럼 뜻·뉘앙스·IPA·예문을 완벽히 제공하지 않음.
- IPA는 신뢰할 수 있는 발음 사전/발음 데이터에서, 뜻과 품사·용법은 라이선스를 확인한 사전 데이터에서 확보.
- AI는 핵심·주변 의미 선별, 쉬운 발음 재표기, 뉘앙스 설명, 예문 작성, 유의어 비교를 담당.
- 저작권 있는 사전의 정의/예문을 무단으로 대량 복제하거나 배포하지 않도록 할 것.

## 3. 콘텐츠 생성 전략 — **B 방식 확정**

1. 학술 코퍼스 및 정식 배포 자료에서 표현 목록과 빈도 메타데이터를 수집.
2. 활용형 묶기(lemma), 중복 제거, 고유명사·불필요 표현 제거, 유형 분류(vocabulary/phrasal verb/idiom; 필요 시 collocation).
3. 정확한 품사·사전 의미·발음 등 기초 사실을 외부 데이터에 근거해 정리.
4. **AI 배치 작업으로 학습 콘텐츠를 사전 생성**하여 구조화된 JSON/SQLite 등에 저장.
5. 자동 검증: 필수 필드, IPA·표기 일치, 의미/예문 정합성, 과도한 뜻 추가, 중복, 출처, 라이선스 및 형식 검사.
6. 표본 수동 검수와 문제 항목 재생성. AI 설명은 검증 전 상태로 표시하며, 실제 사용 빈도·의미 비중은 AI가 임의로 만들지 못하게 함.
7. 학습 웹앱은 저장된 콘텐츠를 즉시 읽고, 사용자 학습 기록만 별도 저장.

**비용 원칙:** 시작부터 전체 수만 개를 생성하지 않는다. 소규모 샘플 → 상위 1,000개 + PHaVE → 5,000개 이상으로 확장한다. ChatGPT 구독과 별도의 API 사용료는 구분하며, 배치 생성에 유료 API를 쓰는 경우 예상 토큰/비용을 사전 계산한다.

## 4. 한 표현의 최종 카드 구성

### 상단
- 표제어/표현, 유형, 품사, 미국 영어 기준.
- 출처와 빈도(가능한 경우 명확한 코퍼스 이름 및 별도 순위/지표).

### Pronunciation
- **IPA 발음기호**: 예 `reluctant` /rɪˈlʌk.tənt/.
- **Easy Pronunciation**: 영어 철자를 이용한 읽기 쉬운 음절 분해. 예 `ri-LUK-tuhnt`.
- **강세 음절을 대문자**로 표시하고, 필요할 때 한 줄로 발음 팁 설명.
- 사용자가 제시한 스타일 예: `Cecelia → suh-SEE-lee-uh`와 같은 직관적 표기. 표기는 대략적 안내일 뿐 IPA와 실제 원어민 음성이 기준.
- 미국식 발음 오디오(브라우저 TTS 등) 재생 버튼을 추후 포함. TTS 발음의 정확도 한계 인지.

### Meaning / Nuance — 의미별 저장
- **핵심 의미 1개**, 자연스러운 **주변 의미 0~2개**.
- 모든 단어에 억지로 세 의미를 채우지 않음.
- 각 의미(sense)마다:
  - 한국어 풀이 + 짧은 영어 정의
  - **핵심 뉘앙스**: 단어가 주는 느낌, 사용 상황, 화자의 태도
  - register: 일상/격식/문어 등
  - connotation: 긍정/중립/부정 등(해당할 경우)
  - 자연스러운 실전 **영어 예문**과 한국어 해석. 가능하면 일상 예문 및 일반/독해 예문
  - 자주 쓰는 패턴/콜로케이션
- 단어 전체 차원의 **유의어 차이**도 제공. 의미에 따라 차이가 달라지면 sense에 연결.
- 구동사는 각 의미와 예문을 구분. 예: `figure out` = 이해하다 / 해결법을 찾다 / 계산해서 알아내다(설명 예시, 의미별 중요도는 자료로 검증).

### 예시 카드(내용 품질 참고)
- Word: `reluctant` / adjective
- IPA: `/rɪˈlʌk.tənt/`
- Easy: `ri-LUK-tuhnt`
- Core: 꺼리는, 내키지 않는 / unwilling or hesitant to do something
- Nuance: 하기 싫다고 강하게 거절한다기보다 내키지 않아 주저하는 느낌. 결국 행동할 수도 있음.
- Example: `She was reluctant to accept the offer.` / 그녀는 제안을 받아들이기를 꺼렸다.
- Common pattern: `reluctant to + verb`
- Synonym comparison: `reluctant` vs `hesitant` vs `unwilling` vs `resistant`.

## 5. 학습 경험 및 UI

기본 4개 탭(가안):
1. **Home**: 알고 있는 어휘, 학습 중 어휘, 오늘 복습 수, 범주별 진도.
2. **Explore**: 검색, 빈도순 탐색, Vocabulary/Phrasal Verb/Idiom 필터, 숙련도 필터.
3. **Study**: 카드 앞뒤 보기, 의미·발음·예문·뉘앙스 보기, `모름 / 애매함 / 알고 있음` 평가.
4. **Review**: 저장된 기록에 기초한 간격 복습. 초기에 단순 알고리즘으로 구현, 후속으로 FSRS 고려.

초기 수준 진단으로 이미 알고 있는 고빈도 단어를 건너뛰고, 모르는 고빈도 어휘부터 공부하는 **혼합형** 학습 방식이 추천된 상태이며, 최종 선택은 아직 명시적으로 확정되지 않음.

학습 상태: `New`, `Learning`, `Review`, `Mastered` (이름 변경 가능).

## 6. 가벼운 웹앱의 기술 구조(초안)

- React + Vite
- Tailwind CSS
- IndexedDB: 개인별 학습 상태 및 복습 기록
- 정적 JSON 또는 SQLite에서 내보낸 JSON: 미리 생성한 학습 콘텐츠
- CSV/TSV 가져오기 및 백업·복원
- 로그인·서버·클라우드 DB·유료 AI 호출은 V1에 필수 아님
- 브라우저 데이터 삭제에 대비한 파일 백업 필수
- 나중에 배포한다면 외부 코퍼스·사전·AI 생성 예문의 배포 권리 검토

## 7. 데이터 모델 제안

- `entries`: id, lemma, category, pos, source_ids, frequency_metadata, ipa_us, easy_pronunciation, stress_note, audio_source, content_status
- `senses`: id, entry_id, priority(core/secondary), ko_gloss, en_definition, nuance, register, connotation, sense_order, evidence
- `examples`: id, sense_id, sentence_en, translation_ko, example_type, provenance
- `collocations`: id, entry_id/sense_id, phrase, meaning, evidence
- `synonym_contrasts`: id, sense_id, other_word, difference, example
- `sources`: id, name, citation, version, license, url, retrieved_at
- `study_progress`: entry_id or sense_id, status, last_reviewed, due_at, stability/difficulty(optional), attempts
- `review_history`: entry_id/sense_id, timestamp, rating, result

**중요한 설계 결정:** 학습 내용은 의미(sense) 중심, 빈도 자료는 코퍼스별 원출처 보존. AI 생성 콘텐츠의 검수 상태와 출처를 기록.

## 8. 개발 순서

**V1 — 실제 쓸 수 있는 최소 기능**
- React 웹앱 시작, 데이터 스키마 정의, 샘플 단어 카드 연결.
- 단어 검색, 유형/학습 상태 필터, 의미별 상세 카드.
- IPA + 쉬운 발음 표기 + 강세, 예문, 뉘앙스, 유의어 차이 표시.
- 학습 평가 및 IndexedDB 저장, 간단한 복습 일정, 백업·복원.
- 다운로드한 공개/사용권 있는 코퍼스 CSV/TSV를 정제하는 Python 스크립트.

**V2**
- 초기 어휘 수준 진단, 빈도 기반 학습 추천.
- FSRS 등 정교한 간격 반복, 다의어별 숙련도.
- 발음 음성 및 오디오 품질 확인.
- 배치 AI 생성·검증 파이프라인 고도화.

**V3**
- 문맥 퀴즈, 영작, 비슷한 표현 선택, 능동적 회상.
- 필요할 경우 선택적 AI 피드백.

## 9. 현재까지 결정/미결 사항

### 확정
- 가벼운 웹앱으로 시작.
- AI가 콘텐츠를 **미리 생성해 저장하는 B 방식**.
- 원어민 실사용 빈도를 반영한 자료를 바탕으로 함.
- COCA 무료 5,000 + SUBTLEX-US + PHaVE + idiom 연구 목록 우선 검토.
- 신조어와 인터넷 유행어는 제외.
- IPA와 쉬운 영어식 발음, 강세 표시.
- 예문과 번역, 뉘앙스, 유의어 차이, 콜로케이션을 포함.
- 의미는 핵심 1개 + 실질적으로 중요한 주변 0~2개, 무조건 3개로 맞추지 않음.

### 아직 검증·결정 필요
- 실제 다운로드되는 코퍼스 파일 포맷 및 데이터 재배포/변형 허가 범위.
- COCA 유료 자료 구매 여부(현재는 필요 없음).
- 사전/발음/예문 데이터 출처 및 라이선스.
- AI 배치 생성에 쓸 구체적 모델, 예산, 검수 기준.
- 학습 추천 방식 최종 확정(혼합형 추천).
- 웹앱 명칭, 디자인 세부, 실제 배포 방식.

## 10. 다음 대화에서 즉시 할 일

1. 자료별 실제 접근 가능한 파일·형식·라이선스를 확인하고, 공식 링크와 함께 데이터 수집 계획 확정.
2. V1 기능 명세와 데이터 구조(JSON 예시/DB 스키마)를 완성.
3. 샘플 20~50개로 동작하는 첫 웹앱을 **실제로 구현**하고 실행 방법 제공.
4. 공개 데이터 정제 스크립트와 AI 배치 생성용 프롬프트/JSON 스키마/품질 검증 규칙 작성.
5. 기능 검증 후 실제 단어 데이터 규모 확대.

주의: 이 문서는 기존 대화에서 합의한 **기획 인수인계**이며, 실제 코퍼스 데이터 다운로드·정제나 웹앱 코딩까지 완료됐다는 의미는 아니다.
