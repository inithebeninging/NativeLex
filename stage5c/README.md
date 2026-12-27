# NativeLex Stage 5C — Learning Vocabulary Selection

Stage 1~5B는 전혀 수정하지 않는다(매 실행 후 SHA-256 비교로 확인). Stage5B의 945MB DB는 복제하지 않고 **ATTACH DATABASE ... mode=ro**로 읽기 전용 연결해 조인만 수행한다 — Stage5C 자체 DB는 209MB로, 새로 계산한 표(foundation/inflection/pools/pilot/beta)만 담는다.

## 실행

```bash
cd stage5c
python3 build_all.py --stage5b ../stage5b/output/nativelex_stage5b.sqlite --out output   # 약 10~15초
python3 validate.py
```

## 2. Stage5B 재검증 — 확인된 사실

- **`preserve::중상급_상급_어휘_또는_확장의미` 76,818개를 직접 조회한 결과, 그중 2,831개가 NGSL 핵심(기초_어휘 태그) 단어였다.** `the`, `a`, `and`, `of`, `have`, `do`, `go`, `get`, `make` 같은 극기초 단어가 전부 이 "중상급" 라벨에 섞여 있었다 — **사전 등재만으로 중상급 학습 후보로 분류되고 있었다는 지적이 정확히 맞았다.** Stage5C의 핵심 작업은 이 혼동을 Foundation Pool / Core Learning Pool로 분리하는 것이다.
- **활용형 7,737개("독립_의미가_있는_활용형") 판정 기준을 재확인한 결과, 실제 버그를 발견했다.** `cats`(복수형)와 `walked`(과거형)는 WordNet 직접 의미가 0개이고 Kaikki 항목도 100% `form-of`(단순 참조, "plural of cat" 등)뿐인데도 Stage5B에서 "독립 의미가 있는 활용형"으로 잘못 분류되어 "중상급" 일반 어휘로 보존되고 있었다. 원인: Stage5B는 "직접 매칭 항목이 존재하는지"만 확인했지 "그 항목의 의미가 form-of 참조가 아닌 실제 정의인지"는 확인하지 않았다. **수정**: 의미(sense) 단위로 `is_form_of_reference` 플래그를 확인하도록 변경.
- **50.5%(Stage5A) vs 42.9%(Stage5B 검증)의 차이**: 두 수치는 서로 다른 기준이다. Stage5A의 50.5%는 WordNet만으로 매칭된 비율이고, Stage5B 검증에서 다시 집계한 42.9%도 WordNet만 기준이라 사실 같은 수치여야 하는데, Stage5B 빌드 수정(품사 불일치 브리지 제외 등) 때문에 WordNet "직접" 매칭 모수 자체가 51,306(Stage5A)→43,631(Stage5B)로 줄었다. **이번 단계에서 동일 분모(전체 101,715)와 동일 기준(직접 매칭만)으로 재집계**해 WordNet 42.9%, WordNet∪Kaikki 82.4%임을 재확인했다(아래 보고 참고).
- **표제어 수(101,715)와 독립 표제어 수(81,999, 순수 활용형 19,716개 제외)를 구분**해서 집계했다.

## 3~4. 기초 어휘 정책(C∪D) 및 활용형 정리

- `foundation_basis` 테이블: COCA-top3000(lemma rank) ∪ NGSL-1.2/NGSL-Spoken-1.2 = **3,176개**(COCA 2,626 + NGSL 2,833, 교집합 2,283). NGSL-31k-research는 제외.
- **기초 어휘라도 전체를 중상급으로 복구하지 않는다** — `sense_basic_advanced` 테이블이 기초 어휘 3,176개의 각 의미를 Kaikki `topics` 필드(전문분야 라벨, 사전 등재 순서 아님)로만 분류: 전문분야 라벨이 있으면 심화 신호, 없으면 기본 의미. 기본 의미만 있으면 Foundation Pool, 심화 신호가 있는 의미는 Advanced Sense Pool로 **별도 분리**(헤드워드가 두 풀에 동시에 걸칠 수 있음, 중복집계 아님).
- **알려진 한계**: topics가 없는 비유적 확장 의미(예: `building`의 "거주자들" 의미)는 심화 신호로 잡히지 않고 기본 의미로 처리된다 — 사전 순서를 기본 의미로 가정하지 않기 위한 보수적 선택의 대가다. `config/foundation_and_pool_policy.json`에 명시.
- **활용형 재정의**: Stage4의 `form_links` 증거에 더해 **Kaikki `kaikki_forms` 테이블(품사변화 태그: plural/past/participle/comparative/superlative 등)을 추가 증거로 사용**해 `slower`, `quicker`, `biggest` 같은 비교급/최상급(Stage4 regex가 원래 놓쳤던 범위)까지 포함, 활용형 탐지 건수가 11,223→**30,126**으로 늘었다.
- 독립 의미 판정: `has_independent_sense` = WordNet 직접 의미 ≥1 **또는** Kaikki 비-form-of 의미 ≥1. `running/building/interested/interesting`은 실제로 독립 의미가 있어(형용사/명사 고유 정의) 정상 유지, `cats/walked`는 수정으로 제외됨.

## 5. 9개 풀

| 풀 | 표제어 수 |
|---|---:|
| Valid Vocabulary Pool | 80,129 |
| **Core Learning Pool** | **54,989** |
| Foundation Pool | 3,130 |
| Advanced Sense Pool | 4(헤드워드 전체-전문) / 9,035(의미 단위, 기초어휘에 걸침) |
| Specialized Pool | 1,481 |
| Rare Pool | 67 |
| Excluded Pool | 21,586 |
| Unresolved Pool | 20,458 |
| Expression Pool(Kaikki 다중단어, Stage5B 그대로 이관) | 225,783 |

합계(Foundation+Core+Unresolved+Excluded+Specialized+AdvancedSense단독+Rare) = 101,715, 단어 손실 없음. Expression Pool은 구성 단어의 기초어휘 여부와 무관하게 독립적으로 관리된다(Stage5B에서부터 그렇게 설계됨).

## 6~8. 우선순위/라이선스

- `priority_indicators`(Stage5B)는 **그대로 가져왔을 뿐 재계산하지 않았다** — 최종 가중치는 Stage6 이후로 보류.
- 공개배포가능 95,615 / 로컬연구용전용 6,100(그중 5,666은 Unresolved Pool, 434는 Excluded Pool에 몰려있음 — Core Learning Pool 54,989개는 전부 공개배포가능). 단어 자체(저작권 없음)·빈도데이터(출처별 tier)·사전정의(현재 전부 allowed_with_conditions)·편집콘텐츠(아직 미생성)를 구분 기록.

## 산출물

```
stage5c/
├── README.md
├── build_foundation_and_inflection.py, build_pools.py
├── build_licensing_and_priority.py, build_pilot_and_beta.py, build_all.py, validate.py
├── config/foundation_and_pool_policy.json
└── output/
    ├── nativelex_learning_pools.sqlite (209MB, Stage5B 복제 없음)
    ├── build_report.json, classification_report.json
    ├── core_learning_pool.csv, advanced_sense_candidates.csv, foundation_pool.csv,
    │   specialized_pool.csv, rare_pool.csv, unresolved_pool.csv, excluded_candidates.csv
    ├── pilot_50.csv, pilot_50.jsonl, beta_600_candidates.csv
```
