# NativeLex Stage 5A — Dictionary Enrichment & Vocabulary Classification

Stage 4(`stage4/output/nativelex_integrated.sqlite`)를 읽기 전용으로 열어 Open English WordNet을 연결하고, 다중 태그 분류 + 예비 학습상태를 추가한다. Stage 1~4의 어떤 파일도 쓰지 않는다(매 실행 후 SHA-256으로 확인). 단어를 물리적으로 삭제하지 않으며, 베타 600단어는 이번 단계에서 선정하지 않는다.

## 실행

```bash
cd stage5
python3 dictionary_sources/fetch_wordnet.py                 # 1) 사전 다운로드(이미 있으면 해시 비교 후 생략)
python3 build_all.py \
  --stage4 ../stage4/output/nativelex_integrated.sqlite \
  --wordnet-gz dictionary_sources/english-wordnet-2026.xml.gz \
  --manifest dictionary_sources/source_manifest.json \
  --out output                                                # 2) 통합 DB 생성(매 실행 전체 재생성, pending->원자적 교체)
python3 validate.py                                           # 3) 검증 + CSV/JSON 산출물 생성
```

**가상환경이 없다** — 표준 라이브러리(`sqlite3`, `xml.etree.ElementTree`, `gzip`, `urllib`)만 사용했고, pip로 설치한 외부 패키지가 전혀 없으므로 venv를 만들 필요가 없었다. 과제 지시문은 "라이브러리를 사용하는 경우" venv를 만들라고 했으므로, 쓰지 않은 경우에는 만들지 않는 것이 정확한 이행이라고 판단했다.

## 1. 사전 데이터 확보

| 항목 | 값 |
|---|---|
| 사전 | Open English Wordnet (OEWN) |
| 버전 | 2026 (표준판, "2026+"가 아님) |
| 공식 배포처 | https://en-word.net/downloads |
| 다운로드 URL | https://en-word.net/downloads/english-wordnet-2026.xml.gz |
| 형식 | WN-LMF 1.5 XML (gzip) |
| 파일 크기 | 11,306,835 bytes |
| SHA-256 | `4be64823834af267cb311995bcd46fca7a64f1c7d5b5f21c3fd747f78b861c5c` |
| 라이선스 | Creative Commons Attribution (CC-BY) 4.0 |
| 저작자 표시 조건 | "Open English Wordnet is derived from Princeton WordNet by the Open English Wordnet Community..." + McCrae et al. (2019) 인용 요구 (`dictionary_sources/source_manifest.json` 전문 보존) |
| 수집 날짜 | 2026-12-14 (UTC) |

**중요한 특성**: 2026 표준판은 인명/지명/브랜드 등 고유명사를 Open English Namenet이라는 별도 자료로 분리했다 — 즉 이 사전 자체가 `Microsoft`, `London`, `John`, `Apple`(대문자) 같은 표제어를 구조적으로 포함하지 않는다. 이는 버그가 아니라 사전의 설계이며, 아래 매칭 결과에서 이 단어들이 "매칭 없음"으로 나오는 이유다.

대용량 Wiktionary/Wikidata 덤프는 받지 않았다(지시대로).

## 2~4. 사전 연결 / 다중 태그 분류 — 설계

- `stage4_*` 테이블은 Stage4 DB를 읽기 전용으로 복사한 **거울(mirror)** 이다. ID는 그대로 유지한다.
- `wn_*` 테이블은 WN-LMF XML을 그대로 옮긴 원문 계층이다.
- `headword_wordnet_matches`/`headword_dictionary_senses`는 NativeLex 편집 계층으로, 매칭 방식(`match_method`)과 신뢰도(`match_confidence`)를 함께 저장한다:
  - `exact_lemma`(high): 철자 그대로(대소문자 구분) WordNet Lemma와 일치
  - `exact_form`(high): 철자가 WordNet이 직접 기록한 불규칙 활용형(`<Form>`)과 일치
  - `stage4_lemma_bridge`(medium): Stage4 `inflection_candidates`로 확인된 원형을 거쳐 그 원형이 WordNet과 정확히 매칭
  - `casefold_candidate`(low, **정보성 전용**): 대소문자만 다름 — 절대 의미 데이터를 공급하지 않음. 이 덕분에 `Apple`이 `apple`의 뜻을 가져오지 않고, `ATM`(현금인출기)과 `atm`(기압 단위, WordNet에 실제로 별도 존재)이 병합되지 않는다.
- `headword_dictionary_senses`는 의미(synset) 단위로 한 행씩이며, 정의/유의어(같은 synset의 다른 표제어)/반의어(`SenseRelation relType=antonym`)/예문/의미관계(`SynsetRelation`)를 JSON 컬럼에 담는다.

## 5. 1차 필터링 — 실제 구현된 규칙만 기록

| 태그/상태 | 구현 여부 | 근거 |
|---|---|---|
| 오탈자 또는 문자열 노이즈 → exclude_candidate | 구현(37건) | HTML 엔티티 잔재(`&amp;`), `*`/`@`/`_` 기호 포함 — café/attaché 같은 정상 악센트 단어는 제외하지 않음 |
| 기초 어휘 | 구현(2,833건) | **NGSL-1.2 + NGSL-Spoken-1.2만** 사용, NGSL-31k-research는 명시적으로 제외 |
| 심화 의미 학습 후보 / advanced_sense_candidate | 구현(2,534건) | 기초 어휘이면서 WordNet상 synset≥2 또는 품사≥2(다의어) — 기초 어휘라고 심화 의미를 지우지 않음 |
| 활용형 / 독립 의미가 있는 활용형 | 구현(8,289 / 2,934건) | Stage4 `form_links` 증거 + WordNet에 그 철자 자체의 독립 항목이 있는지로 구분 |
| 고어 | 구현(62건) | 연결된 WordNet 정의 텍스트에 "archaic" 명시 |
| 약어 | 구현(12건, **uncertain**) | 전체 대문자 2~6자 + WordNet 표제어 자체가 그 대문자 철자 — 확정 아님 |
| 인명/지명/브랜드/기관명/실용 약어/전문 어휘/희귀 어휘 | **미구현(0건)** | 외부 고유명사·전문용어 목록이 없어 "충분한 근거"가 성립하지 않음. 대소문자만으로 판정하지 말라는 지시를 지키기 위해 의도적으로 비워둠 |

학습상태(`vocabulary_learning_status`)는 태그와 별도 테이블이며, 위에서부터 순서대로 첫 매치 규칙을 적용한다(노이즈→기초어휘+다의어→기초어휘→WordNet매칭→활용형대기→보류). `specialized_candidate`는 이번 라운드에 0건이다(전문 어휘 판정 근거 없음).

빈도 하한선이나 순위 가중치는 어디에도 사용하지 않았다(지시대로).

## 6. 라이선스 관리

- `dictionary_sources` 테이블에 Open English Wordnet(CC-BY 4.0, `allowed_with_conditions`)만 새로 추가했다.
- `stage4_sources`는 Stage4의 판정을 **그대로 복사만** 했다 — SUBTLEX-US/PHaVE·PHRASE/국무부 자료는 여전히 `blocked_pending_review`다.
- 사전 쪽 라이선스가 풀렸다고 해서 Stage4의 제한 코퍼스에서 파생된 콘텐츠가 자동으로 풀리지 않는다. `distribution_eligible_dictionary_senses` 뷰는 **WordNet 쪽 라이선스만** 반영하며, 어떤 표제어의 빈도/출처가 Stage4에서 막혀 있는지는 Stage4의 `distribution_eligible_observations`를 별도로 계속 확인해야 한다(한쪽이 열렸다고 다른 쪽까지 열리는 자동 전이는 구현하지 않았다).

## 산출물

```
stage5/
├── README.md
├── dictionary_sources/
│   ├── fetch_wordnet.py
│   ├── source_manifest.json
│   └── english-wordnet-2026.xml.gz
├── build_dictionary_layer.py   # 사전 파싱 + 매칭
├── build_classification.py    # 다중 태그 + 학습상태
├── build_all.py                # 오케스트레이터(재실행해도 중복 없음)
├── validate.py                 # 검증 + CSV/JSON 산출물 생성
└── output/
    ├── nativelex_dictionary.sqlite
    ├── build_report.json
    ├── classification_stats.json
    ├── representative_words_review.csv
    ├── random_sample_100_review.csv
    └── sources_and_licenses.csv
```
