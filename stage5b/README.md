# NativeLex Stage 5B — Dictionary Expansion & Advanced Vocabulary Filtering

Stage 1~5A는 전혀 수정하지 않는다(매 실행 후 SHA-256 비교). 101,715개 표제어는 전부 보존하며, 이번 단계에서도 단어를 물리적으로 삭제하지 않는다.

## 실행

```bash
cd stage5b
python3 dictionary_sources/fetch_kaikki.py     # 534MB, 이미 있으면 재다운로드 생략
python3 dictionary_sources/fetch_namenet.py    # 12.9MB
python3 dictionary_sources/fetch_cmudict.py    # 3.6MB
python3 build_all.py \
  --stage4 ../stage4/output/nativelex_integrated.sqlite \
  --stage5a ../stage5/output/nativelex_dictionary.sqlite \
  --out output                                  # 약 10~11분 (Kaikki 3.2GB 스트리밍 파싱)
python3 validate.py
```

가상환경 없음(표준 라이브러리만 사용: `sqlite3`, `gzip`, `xml.etree.ElementTree`, `csv`, `hashlib`, `urllib`).

## 2. 외부 사전 확장 — 확인한 사실과 선택 근거

### Wiktionary / Kaikki
- 전용 영어 전용 추출본: `https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl.gz`
- 압축 534,186,395 bytes(~509MiB), 비압축 약 3.2GiB — **디스크에는 압축본만 보관**, 파싱은 `gzip.open()` + 줄 단위 `json.loads()`로 스트리밍(전체를 메모리에 올리지 않음).
- 라이선스: kaikki.org 자체가 아니라 **영문 Wiktionary 원문의 라이선스**를 그대로 따른다 — CC BY-SA 4.0 **+** GFDL **이중 라이선스**(`en.wiktionary.org/wiki/Wiktionary:Copyrights`에서 원문 확인). kaikki.org는 추출 도구일 뿐 별도 권리자가 아니다.
- **태그 체계는 추측하지 않고 전체 파일을 한 번 스캔해 실제 분포를 확인한 뒤** 매핑표를 만들었다(`build_kaikki_layer.py` 상단 주석에 근거 기록). 핵심 발견: `pos=='name'`이 고유명사 신호(202,381건), `archaic/obsolete/dated/historical/slang/informal/formal/vulgar/derogatory/offensive/euphemistic/humorous/dialectal/nonstandard/rare/uncommon/misspelling` 등 사용범위 태그, `US/UK/Canada/Australia/Scotland/Ireland/India/New-Zealand/Wales` 지역 태그, `abbreviation/initialism/acronym/clipping` 약어 태그, `form-of/alt-of`(독립 의미가 아닌 참조성 의미 표시), 그리고 `senses[].topics`(전문 분야 — `law`,`medicine`,`linguistics`,`nautical` 등 실제 깨끗한 도메인 라벨, `categories` 필드는 번역/메타 통계라 전문분야 근거로 쓰기엔 부적합함을 확인하고 배제).

### Open English Namenet
- 별도 Namenet 저장소나 Wikidata 덤프를 받지 않고, **같은 en-word.net 배포처의 "2026-plus" 판**(12.9MB, CC-BY 4.0, 표준 2026판에 고유명사만 추가한 버전)을 받아 **표준판과의 증분만** 계산했다: 161,925 − 136,018 = **25,907개** 증분 lemma. "필요한 범위만 확보" 지시에 맞춰 Wikidata 전체 덤프는 받지 않았다.
- 이 신호는 **"이름으로 등재되어 있다"는 사실일 뿐**, 일반 의미가 없다는 증거가 아니다 — 아래 필터링 로직에서 일반 의미가 하나라도 직접 확인되면 절대 제외하지 않는다.

### CMUdict
- `github.com/cmusphinx/cmudict`(CMU의 활성 유지 공식 미러)에서 `cmudict.dict`(135,166줄)와 라이선스를 받음. 라이선스 텍스트가 이 프로젝트의 `web/dist/NOTICE.txt`에 이미 있던 CMU 문구와 **바이트 단위로 동일**함을 `diff`로 확인.
- 발음 교정/음성인식 기능은 구현하지 않았다 — 순수 조회 테이블(ARPAbet 음소 + 강세 숫자 + 변이 인덱스)뿐이다.

## 3. Stage 5A 오류 점검 결과

| 점검 항목 | 결과 |
|---|---|
| 기초어휘 2,833 vs 심화후보 2,534 vs advanced_sense_candidate 수 불일치 | **실제로는 불일치 없음.** Stage5A 원본 출력을 다시 확인한 결과 2,833 = 299(foundation_only) + 2,534(advanced_sense_candidate)로 정확히 일치했다. 작업 지시에 언급된 "9개"라는 수치는 이번 재검증에서 재현되지 않았다. |
| 태그 우선순위/상태 결정 규칙 | Stage5A의 first-match 순서를 재검토 — 로직 자체는 일관적이었음. Stage5B는 이를 다단계(headword/sense) 증거 기반으로 재설계해 더 세분화했다. |
| 원형의 특정 의미의 archaic이 전체/활용형에 전파되는 문제 | **실제 버그로 확인됨.** `hath`가 WordNet에 직접 항목이 없어 Stage5A는 `have`로 브리지했는데, `have`의 19개 의미 중 "have sex with; archaic use" 단 1개 때문에 `hath` 전체가 고어로 태깅됐다. Stage5B는 register 태그를 **직접 매칭된 의미에서만** 뽑도록 고쳤다(`register_tags_suppressed` 플래그). 결과적으로 `hath`는 여전히 고어로 태깅되지만, 이번엔 Kaikki가 `hath` 자체에 대해 직접 갖고 있는 `archaic` 센스 때문이며, 근거가 훨씬 명확하다. |
| headword 태그와 sense 태그 혼합 | `tags_v2.level`(headword/lexical_unit/sense/surface_form)로 명시적 분리. |
| 정확매칭/활용형매칭/casefold후보 미구분 | Stage5A 코드를 재검토한 결과 **이미 분리되어 있었다**(`match_method != 'casefold_candidate'` 조건으로 센스 테이블에서 제외). 이번 단계에서 casefold 후보가 `headword_dictionary_senses_v2`에 전혀 섞이지 않았음을 재검증했다(0건 확인, 아래 6번 참고). |
| 브리지 연결의 품사 불일치 | **실제 버그로 확인됨.** Stage4의 `inflection_candidates.evidence_json`에 있던 `pos_raw` 힌트를 Stage5A의 거울 복사 단계에서 버렸던 것이 원인. Stage5B는 Stage4 DB에서 직접 다시 읽어 품사 호환성을 확인 — 재검토 대상 8,353건 중 **3,364건(40.3%)이 품사 불일치**로 확인되어 다운그레이드/센스 생성에서 제외했다. |

## 4. 정밀 필터링 — `precise_filter_decision` 규칙 요약

exclude_candidate 5종, separate_pool 3종, preserve 2종, review_required(근거부족/충돌) — 상세 근거는 `build_classification_v2.py` докstring과 코드 주석에 규칙별로 기록. 핵심 원칙:
- 고유명사 신호 + 일반 의미 공존 → **반드시 preserve**(exclude 아님).
- 전문분야 topics 태그는 **그 의미(sense)에만** 붙고, 모든 직접 의미가 전문분야일 때만 headword가 separate_pool 후보.
- "사실상 사용되지 않는 고어" exclude는 **직접 확인된 의미가 전부 archaic/obsolete/dated/historical일 때만** — 일반 의미가 하나라도 있으면 preserve.
- WordNet과 Kaikki가 다른 판단(WordNet=일반 의미 직접 존재, Kaikki=해당 철자의 모든 직접 항목이 고유명사)을 내리면 자동 해결하지 않고 `review_required`+`출처간_충돌`로 둔다(3건 발견, validate.py 출력 참고).

## 5. 정책 A/B/C/D — 단일 출처 원칙

A/B/C는 **COCA-top5000 lemma rank만** 사용(1~5050 범위 안에서 세 컷오프 모두 처리 가능해 SUBTLEX/COCA-sample과 섞을 필요가 없었음). D는 기존 NGSL-1.2+NGSL-Spoken-1.2 정의를 재사용. 넷 다 `심화_의미_학습_후보` 태그가 있으면 예외 처리(보존)하며, 랭크가 없는 단어는 0이 아니라 "결측"으로 둔다(제외 대상에서 자동 제외). `config/filtering_policy.json`에 컷오프 값을 분리해 두어 코드 수정 없이 비교 조건을 바꿀 수 있다.

## 6. 우선순위 지표 — 실험용, 미확정

`priority_indicators.composite_is_final = 0`으로 고정. 콜로케이션·문맥다양성 데이터가 없어 해당 필드는 아예 만들지 않았다(임의 생성 금지 원칙).

## 7. 라이선스

`dictionary_sources`에 3개 신규 출처(Kaikki/Namenet/CMUdict)를 기록했고 전부 "allowed_with_conditions"(각자의 조건부 — Kaikki는 ShareAlike, Namenet/CMUdict는 저작자 표시). `stage4_sources`는 Stage4 판정을 그대로 복사만 했다(SUBTLEX-US/PHaVE·PHRASE/국무부 자료는 여전히 blocked_pending_review). 한 출처의 라이선스가 풀렸다고 다른 제한 출처에서 파생된 콘텐츠까지 자동으로 풀리게 하는 로직은 없다.

## 산출물

```
stage5b/
├── README.md
├── dictionary_sources/{fetch_kaikki.py, fetch_namenet.py, fetch_cmudict.py, *.jsonl.gz/*.xml.gz/*.dict, *_source_manifest.json}
├── build_kaikki_layer.py, build_namenet_layer.py, build_cmudict_layer.py
├── build_corrections.py, build_classification_v2.py
├── build_policy_thresholds.py, build_priority_score.py, build_all.py, validate.py
├── config/filtering_policy.json
└── output/
    ├── nativelex_stage5b.sqlite, build_report.json, classification_stats.json
    ├── policy_A_top1000_candidates.csv ... policy_D_ngsl_core_candidates.csv
    ├── exclusion_reasons.csv, boundary_cases_review.csv
    ├── representative_words_review.csv, random_sample_100_review.csv
    └── sources_and_licenses.csv
```
