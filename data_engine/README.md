# NativeLex 전체 어휘 풀과 샘플 50개

사용자 수정 요구를 반영했다. 전체 어휘를 활용하며 우선 학습 목록을 만들지 않는다. COCA나 NGSL에 포함되었다는 이유로 학습 대상이나 순서를 결정하지 않는다.

## 적용한 기준

- 전체 101,715개 표기를 보존한다.
- 같은 의미의 ing/s/es/ed 등 활용형은 기본 단어와 연결하여 학습 후순위에 배치할 대상으로 별도 추린다.
- 접미사만 보고 기계적으로 잘라내지 않는다. 원자료의 표제어 연결을 확인하고, 의미가 같은지 검수한다.
- meeting/building처럼 활용형과 독립된 명사 의미가 공존할 수 있는 항목은 독립 의미를 유지한다.
- 품사가 달라도 의미가 같거나 충분히 비슷하면 하나의 의미 카드에 사용 가능한 품사를 함께 기록한다.
- 품사가 달라서 의미가 달라지거나, 같은 품사 안에서 의미가 달라지는 항목은 별도 의미로 유지한다.
- 단어의 출처와 품사별 용례는 통합 카드 안에서도 각각 보존한다.

## 현재 코드가 완료한 범위

full_vocabulary_pool은 같은 표기를 하나의 컨테이너로 연결하며 원품사, 원자료의 lexical unit ID, 관측 ID, 정의 후보를 전부 보존한다. 전부 활용 가능한 중간 자료이며 아직 완성 학습 카드가 아니다.

inflection_candidates에는 출처가 제공한 비동일 표제어 연결이 있는 형태를 모았다. regular_suffix_candidate는 ing/s/es/ed 형태로 끝나는 후보이며, other_inflection_candidate에는 다른 변화형도 포함된다. 모든 연결은 의미 확인 전이다. 의미 확인 후 같은 의미의 활용형만 기본 단어 학습 뒤로 배치한다. 후보 표시만으로 독립된 의미를 제거하지 않는다.

sense_groups는 의미가 같거나 비슷하다고 확인된 품사별 항목을 묶어 저장할 자리다. 빈도 자료는 의미 근거가 부족하므로 현재 빈 값이며 sense_merge_status는 pending_evidence다. 품사 코드만 보고 의미가 같다고 확정하지 않았다. 해당 품사로 사용 가능하다는 표시와 의미별 묶기는 사전과 원문 용례 검수 단계에서 완성한다.

## 샘플 50개

sample_50.jsonl은 전체 풀에서 고정 해시 방식으로 고른 형식 확인용 샘플이다. 학습 우선순위나 빈도 순위를 의미하지 않는다. 의미와 발음 등 학습 카드 필드는 다음 콘텐츠 보강 단계에서 채운다.

## 파일

- output/full_vocabulary_pool.jsonl 전체 어휘와 품사/출처 보존
- output/full_vocabulary_pool.csv 전체 표기 확인용 목록
- output/inflection_candidates.jsonl 기본 단어 학습 이후 배치할 활용형 후보
- output/sample_50.jsonl 형식 확인용 샘플 50개
- output/phrase_list.jsonl, phave.jsonl, idioms.jsonl, dialogue_turns.jsonl 기존 표현 추출
- output/summary.json 실제 처리 통계

이전 priority_base와 vocabulary_triage 결과 파일은 이 버전에서 제거했다. 과거에 전달한 압축 파일은 과거 버전이다.

## 재실행

이전 원자료 팩과 2단계 팩을 풀고 같은 상위 폴더에 놓는다. nativelex_stage3에서 실행한다.

```bash
python -m pip install -r requirements.txt
python process.py --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite --raw ../nativelex_sources/raw --converted converted --out output
python validate.py --out output
```

지금 사용자가 직접 설치하거나 실행할 필요는 없다. output에는 실행 결과가 들어 있다.

## 남은 작업

의미별 사전 근거 연결, 활용형 의미 일치 확인, 품사 간 동일/유사 의미 통합, 발음/뉘앙스/예문 등 샘플 50개 카드 보강이 남아 있다. PHRASE 실제 표의 506행과 공식 소개의 505개 차이, 이디엄 자동 추출 경계, 자료별 이용 조건은 계속 검수 대상이다. 모델/API 호출 없이 중간 자료를 처리했다.
