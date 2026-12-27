# NativeLex Stage 7B — Vocabulary Quality Audit & Learning Pool Correction

Stage1~7 파일/DB는 전혀 수정하지 않는다. 모든 연결은 `sqlite3.connect(..., uri=True)` + `ATTACH DATABASE
'file:...?mode=ro'`로만 수행하며, `stage7b/output/stage7b.sqlite`에 보정 레이어만 추가한다.

## 실행 순서

```bash
cd stage7b
python3 scripts/schema.py
python3 scripts/audit_root_causes.py
python3 scripts/corrected_independent_sense.py
python3 scripts/proper_noun_audit.py
python3 scripts/corrected_base_form.py
python3 scripts/build_pools_v2.py
python3 scripts/master_and_corpus_ready.py
python3 scripts/priority_score_v2.py
python3 scripts/beta600_v2.py
python3 scripts/example_profiles.py
python3 scripts/sense_gold_review.py
python3 scripts/collocation_quality.py
python3 scripts/export_deliverables.py
python3 validate.py
```

## 2. 확인된 근본 원인 (추정 아님 — DB 쿼리로 직접 재현)

1. **WordNet exact_form 이중계산**: `stage5(옛 5A)/build_dictionary_layer.py`가 "is"처럼 WordNet이 다른
   원형(be)의 활용형으로 등록해둔 스펠링에 그 원형의 synset 전체를 `match_method='exact_form'`으로 그대로
   붙인다. `stage5c/build_foundation_and_inflection.py`의 `wn_direct_count`가 이 match_method를 구분하지
   않고 전부 합산해 "독립 의미 있음"으로 오판했다. **실측: exact_lemma 없이 exact_form만 가진 헤드워드
   1,514개, 그중 1,512개가 Core Learning Pool에 있었음.**
2. **Kaikki 문법설명 gloss 미태깅**: `was`/`were`/`been`/`had`의 "비-form-of" Kaikki 의미가 전부
   "used to form the past perfect tense", "simple subjunctive of be" 같은 문법 기능 설명문이었다.
   Wiktionary의 `is_form_of_reference` 플래그가 이런 패턴을 일관되게 태깅하지 않음을 확인.
3. **고유명사 판정이 Kaikki pos='name'을 전혀 쓰지 않음**: `stage5b/build_classification_v2.py`는 오직
   "WordNet-Plus 증분에만 있고 표준판엔 없는 이름"(Namenet diff, 25,907개)만 신호로 쓴다. "Tom"처럼 표준
   WordNet판에 이미 있는 흔한 이름은 증분이 아니므로 절대 못 잡는다. **실측: Kaikki pos='name' 매치 헤드워드
   6,252개 중 1,577개가 Core Learning Pool, 어디서도 이 신호를 참조한 적이 없었음.**
4. **base-form 연결이 행 순서에 좌우됨**: "had"가 "have"뿐 아니라 희귀 방언형 "got"/"hade"/"hode"/"hav"의
   활용형으로도 Kaikki에 등록돼 있어, SQL이 반환하는 첫 행(우연히 "got")을 base로 잘못 선택했다.
5. **반증 확인**: 사용자가 우려한 "대명사/관사 전반의 오분류"는 the/a/an/he/she/it 전부 NGSL-core 매치로
   이미 Foundation Pool에 정확히 들어가 있어 **재현되지 않음**(추정이 아니라 직접 쿼리로 반증).

## 3~5. 보정 로직

- **독립의미 v2**: WordNet은 `exact_lemma`만 인정(`exact_form`/`stage4_lemma_bridge`/`casefold_candidate`
  제외), Kaikki는 `is_form_of_reference=0` AND 문법기능 gloss 패턴(17개 정규식, config에 명시)에 안 걸릴 때만
  인정. 빌려온/연결된 의미는 삭제하지 않고 **사전 검색용으로는 계속 보존**한다 — 단지 "이 표제어가 독립
  학습대상이다"의 근거로만 안 쓴다.
- **경계 사례 11개 전수 검증**: building/running/interest/interested/interesting/works/goods/means/
  better/left/found **전부 독립 의미 보존 확인** (형태소 분석기가 다른 원형을 제시했다는 이유만으로 제거하지
  않음).
- **고유명사 v2**: Kaikki `pos='name'` + Namenet + Stage6/6B 실측 PROPN 비율 교차. 일반의미가 하나라도
  있으면 `고유명사와_일반어휘_공존`으로 분리 보존(완전 삭제 아님). Bill/bill, May/may, Rose/rose, Mark/mark는
  이미 Stage4부터 대소문자로 별도 headword_id라 교차오염이 없음을 확인. Apple(대문자)은 애초에 headword
  자체가 없어 해당 없음.
- **Tatoeba placeholder 인명**: Tom의 코퍼스 PROPN 비율 99.99%(68,125문장 중 68,118건) — 일반 어휘 빈도로
  전혀 계산하지 않음.

## 함수명 명시 — function_word_base_lemmas / pure_function_word_lemmas

`config/vocabulary_quality_policy.json`에 두 목록을 분리했다: (1) be/have/do/조동사/관사처럼 **활용형의
원형**으로 쓰일 때만 적용되는 목록(품사 일괄 제외 아님), (2) of/to/in/and/or 등 **스스로가 헤드워드일 때**
명시적으로 매치하는 순수 폐쇄부류 목록. notwithstanding/albeit은 두 목록 어디에도 없어 영향받지 않음(실측
확인: `현대_일반_영어_학습_후보`로 보존됨).

## 산출물

```
stage7b/
├── README.md
├── config/vocabulary_quality_policy.json
├── scripts/ (connect, schema, audit_root_causes, corrected_independent_sense,
│             proper_noun_audit, corrected_base_form, build_pools_v2,
│             master_and_corpus_ready, priority_score_v2, beta600_v2,
│             example_profiles, sense_gold_review, collocation_quality,
│             export_deliverables)
├── validate.py
└── output/
    ├── stage7b.sqlite (경량 보정 DB — 원본 복제 없음, 133MB)
    ├── corrected_core_pool.csv, corpus_ready_pool.csv, removed_from_core_with_reasons.csv
    ├── beta_600_revised.csv, beta_before_after.csv, beta_random_100_review.csv
    ├── sense_gold_review_200.csv
    ├── public_example_coverage.csv, research_vs_public_mmr.csv
    ├── collocation_quality_review.csv
    └── validation_report.json
```

## 알려진 한계 (추가 검토 필요)

- `got`/`going`이 새 Beta600 1~3위를 차지함 — 실제 일반빈도(4,316/5,965건)와 독립의미(8/11개 비-form-of
  Kaikki 의미)가 모두 진짜이긴 하나, 원시 빈도 가중치(20점)가 다소 커서 이런 초고빈도 활용형이 상급 어휘보다
  과대평가될 위험이 있다 — Stage8에서 가중치 재검토 권고.
- 저가치 패턴 탐지(관사+명사 등)는 **플래그만 하고 삭제하지 않음** — "in effect"/"at table"처럼 실제로는
  관용구인데 preserved_article_idioms 목록에 없어 플래그된 경계 사례 존재, 수동 구제 목록 확장 필요.
