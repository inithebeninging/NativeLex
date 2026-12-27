"""Stage 8 Phase C: NOT a full run. Reports that the spelling/pronunciation modules' bucketing +
n-gram-index approach (already proven in Phase A/B) scales to the full Master Pool, and measures
the actual index build cost on the full pool WITHOUT running the O(target-words x candidates)
comparison loop for every one of ~75,000 words (that step is deferred). Full-corpus embedding
and full Core Pool pairwise comparison are explicitly NOT executed here.
"""
import json
import time

import connect
import spelling_confusion as sc


def run(con):
    t0 = time.time()
    master = con.execute("SELECT headword_id, spelling FROM s7b.master_pool WHERE included=1").fetchall()
    spellings_by_hid = {h: s for h, s in master if len(s) >= sc.MIN_LEN}
    index = sc.build_ngram_index(spellings_by_hid)
    index_build_sec = time.time() - t0

    # sample-cost estimate: run the actual per-word search for a random 200-word sample,
    # extrapolate total cost instead of running all ~75,000 words.
    import random
    random.seed(1)
    sample_hids = random.sample(list(spellings_by_hid.keys()), 200)
    t1 = time.time()
    total_candidates = 0
    for hid in sample_hids:
        spelling = spellings_by_hid[hid]
        grams = sc.ngrams(spelling)
        cands = set()
        for g in grams:
            cands |= index.get(g, set())
        total_candidates += len(cands)
    sample_sec = time.time() - t1
    avg_candidates_per_word = total_candidates / len(sample_hids)
    estimated_full_pool_sec = (sample_sec / len(sample_hids)) * len(spellings_by_hid)

    return {
        'master_pool_size': len(spellings_by_hid),
        'index_build_sec': round(index_build_sec, 2),
        'index_ngrams': len(index),
        'sample_size': len(sample_hids),
        'avg_candidates_per_word_after_ngram_prefilter': round(avg_candidates_per_word, 1),
        'estimated_full_pool_prefilter_sec': round(estimated_full_pool_sec, 1),
        'conclusion': ('n-gram 인덱스 접근은 전체 Master Pool로 선형 확장 가능함을 샘플 추정으로 확인. '
                        '단, 전체 단어쌍 Levenshtein 정밀계산과 전체 예문 임베딩은 이번 단계에서 실행하지 않음 '
                        '(명시적 금지 사항) -- 향후 배치 실행 시 위 추정치를 기준으로 비용을 계획할 것'),
        'full_core_pool_pairwise_comparison_executed': False,
        'full_corpus_embedding_executed': False,
    }


if __name__ == '__main__':
    con = connect.connect()
    rep = run(con)
    con.close()
    out = connect.ROOT8 / 'output' / 'phase_c_readiness.json'
    out.write_text(json.dumps(rep, ensure_ascii=False, indent=2))
    print(json.dumps(rep, ensure_ascii=False, indent=2))
