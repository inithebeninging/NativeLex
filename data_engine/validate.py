import argparse
import collections
import json
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--out',type=Path,default=Path('output'));args=p.parse_args()
def load(name):return [json.loads(x) for x in (args.out/(name+'.jsonl')).read_text().splitlines()]
vocab=load('full_vocabulary_pool');assert len(vocab)==101715
assert len({r['id'] for r in vocab})==len(vocab)
assert not (args.out/'priority_base.jsonl').exists()
assert len(load('sample_50'))==50
assert all(r['learning_priority'] is None for r in vocab)
assert {'May','may'}.issubset({r['spelling'] for r in vocab})
work=next(r for r in vocab if r['spelling']=='work')
assert {'n','v'}.issubset(set(work['available_pos_raw']))
assert all(r['lexical_unit_ids'] for r in vocab if r['observation_ids'])
assert all(r['semantic_equivalence']=='pending_sense_check' for r in load('inflection_candidates'))
pv=load('phave');assert sorted(r['source_rank'] for r in pv)==list(range(1,151))
assert all(r['senses'] for r in pv)
assert all(s['status']=='parsed_needs_review' and 0<=s['source_percentage']<=100 for r in pv for s in r['senses'])
turns=load('dialogue_turns');expected={'state_dialogs_full.pdf':30,'state_more_full.pdf':36,'state_everyday_full.pdf':30}
for source,count in expected.items():
 subset=[r for r in turns if r['locator']['file']==source]
 assert len({r['dialogue_id'] for r in subset})==count
assert all('LANGUAGE NOTES' not in r['text'] and 'Language Notes' not in r['text'] for r in turns)
assert all(r['text'].strip() and r['locator']['page']>0 for r in turns)
assert sum(len(r['occurrence_ids']) for r in load('utterance_index'))==len(turns)
print('PASS: full pool retained, no priority shortlist, sample 50, work noun/verb retained, PHaVE 150 ranks and sense percentages, 96 dialogues, occurrence retention')
