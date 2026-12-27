# NativeLex Stage 6 — Corpus Acquisition, Linguistic Processing & Inverted Index

Stage 1~5C는 읽기 전용으로만 사용한다(ATTACH DATABASE ... mode=ro, 복제 없음). 매 빌드 전후 SHA-256 비교로 변경 없음을 확인한다.

## 환경

```bash
cd stage6
python3 -m venv venv
./venv/bin/pip install spacy==3.8.7 click
./venv/bin/python -m spacy download en_core_web_sm   # en_core_web_sm-3.8.0
./venv/bin/pip freeze > requirements.txt               # Python 3.13.9, spaCy 3.8.7 고정
```

## 실행

```bash
python3 build_all.py --tatoeba-target 100000   # ingest -> spaCy -> 역색인 -> 표현 -> 품질 -> 검증
# 1,000,000 확장(이번 단계에서 미실행, 준비만):
./scripts/scale_to_1m.sh --confirm
```

## 2. 코퍼스 출처 — 평가 결과(`corpus_sources/source_evaluation.json`)

7개 후보 중 **3개만 이번 단계에서 실제 사용**하고 나머지 4개(Miller Center/Fed/Wikipedia/Wikinews/Gutenberg 중 Wikinews 포함 5개 평가, 실제론 5개 DEFER)는 가용성·라이선스까지만 확인하고 보류했다(정부/학술/문어체 편중 회피 + "한꺼번에 받지 않는다" 지시).

| 출처 | 결정 | 근거 |
|---|---|---|
| Tatoeba 영어 문장 | **사용** | CC BY 2.0 FR, 2,043,114문장 확인, 현대 일상 영어 비중 최고 |
| Stage5B Wiktionary 예문 | **사용(신규 다운로드 없음)** | 이미 보유, CC BY-SA 4.0+GFDL |
| 국무부 회화(dialogue_turns) | **사용(로컬 전용)** | 이미 보유, 소량(606문장), 라이선스 미해결로 공개 배포 제외 |
| Miller Center 대통령 연설 | 보류 | 확인됨(1,000+편, public domain)이나 정부연설 편중 회피 |
| Fed Reserve(When the Fed Speaks) | 보류 | 확인됨(28,690문서/2.84억단어, CC BY 4.0)이나 극단적 전문용어 편중 |
| Wikipedia 덤프 | 보류 | 확인됨(CC BY-SA 4.0)이나 용량 과대 + 격식체 편중 |
| Wikinews 덤프 | 보류 | 확인됨(CC BY 2.5)이나 일상회화와 거리, 우선순위 낮음 |
| Project Gutenberg | 보류 | 확인됨(public domain)이나 시대적 편향 위험 가장 큼 |

## 3~4. 단계별 규모 및 DB 구조

- Smoke test(10,000) → Initial corpus(100,000, Tatoeba) 순서로 실제 처리. 동일 seed(20261215) 고정 셔플이라 smoke는 initial의 진짜 prefix.
- `corpus_sources` / `documents` / `sentences` / `sentence_source_locations`(중복 텍스트 최소화, 모든 출처·위치 보존) 스키마는 섹션4 명세 그대로 구현.
- Tatoeba(99,998) + Wiktionary 예문(43,051, 고정) + 국무부 대화(606, 96개 dialogue 문서로 분리) = **실제 처리된 문장 143,655개**(100,000 목표 초과 달성, 저품질 강제 포함 없음).

## 5. spaCy 파이프라인

- `en_core_web_sm` 3.8.0, `nlp.pipe(batch_size=1000, n_process=4)`.
- 추출 항목 전부 구현: segmentation/tokenization/lemma/POS/tag/morph/dep/head/NER/noun_chunk/char offset/surface form.
- **체크포인트 실증**: `processed_sentences` 테이블로 중단-재개 가능함을 직접 테스트(이미 처리된 450개는 재실행 시 스킵 확인, 전체 파이프라인 재실행 시에도 11개 테이블 행 수 100% 동일 — 멱등성 확인).
- 처리 속도: 143,655문장 **56.5초**(평균 2,500문장/초), 피크 메모리 약 780MB. **100만 문장 확장 시 예상 5~7분, DB 약 8.4GB**(아래 13번 참고).

## 6. 품질 필터 (`config/quality_filters.json`)

자연스러움/현대성 점수는 전혀 부여하지 않고 전부 관측 가능한 구조적 신호만 사용: 토큰수 구간(7~28 선호), HTML/깨진문자, 과도한 고유명사 비율(>0.3), 특수문자 비율(>0.25), 술어 존재 여부, 비라틴 문자 혼입, 종결부호 존재. **짧은 회화체/명령문은 `short_form`으로 별도 보존**(품질 통과로 간주, 실패 아님).

## 7~8. 역색인 및 Expression Pool

- `word_occurrences`: 정확매칭(표면형/lemma) vs casefold 후보를 엄격히 분리, casefold만으로 병합하지 않음. WordNet sense는 **후보 목록**(POS 호환 의미만 추려서 `candidate_sense_ids_json`)까지만 제공, 확정하지 않음.
- 형태소-활용형 불일치는 `pos_conflicts`에 기록만 하고 자동 해결하지 않음(37,965건, 대부분 `-ing/-ed` 분사형이 WordNet 자체 품사(명사/형용사)와 다른 경우 — 아래 12번 참고).
- Expression Pool: 연속 표현은 lemma n-gram(2~3) 매칭(225,783개 후보 중 12,098개 코퍼스 출현 확인, 130,273회), 비연속/분리형은 dependency 패턴(`verb_particle`/`verb_prep`/`verb_dobj`/`noun_prep`/`adj_noun`/`adv_adj`) 6종을 전부 구현. PMI·결합강도·최종 선별은 Stage7로 명시적으로 미룸.

## 산출물

```
stage6/
├── README.md, requirements.txt, build_all.py, validate.py
├── config/quality_filters.json
├── corpus_sources/{source_evaluation.json, tatoeba_manifest.json, eng_sentences_detailed.tsv.bz2}
├── scripts/{ingest_sentences.py, run_spacy_pipeline.py, build_inverted_index.py,
│            build_expression_structures.py, apply_quality_filters.py, compute_usage_stats.py,
│            scale_to_1m.sh}
└── output/
    ├── corpus.sqlite (1.2GB), corpus_statistics.json, validation_report.json
    ├── vocabulary_coverage.csv, expression_coverage.csv, pilot_50_coverage.csv
    ├── rejected_sentence_samples.csv, random_sentence_review.csv
```
