"""Conservative vocabulary triage and source-grounded expression extraction.
Usage: python process.py --stage2 ../nativelex_stage2/output/nativelex_staging.sqlite --raw ../nativelex_sources/raw --converted converted --out output
DOC conversion must precede this command. All generated expression records require review.
"""
import argparse
import collections
import csv
import hashlib
import json
import re
import sqlite3
from pathlib import Path
import fitz
from docx import Document


def tidy(text):
    return ' '.join(text.replace('\x07', '').replace('\u00ad', '').split())


def identity(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:24]


def write_jsonl(path, records):
    with path.open('w', encoding='utf8') as stream:
        for row in records:
            stream.write(json.dumps(row, ensure_ascii=False) + '\n')


def vocabulary(db, out):
    # One searchable headword container, with all lexical units and senses retained.
    groups = {g: {'id': g, 'spelling': s, 'available_pos_raw': set(), 'datasets': set(),
                  'lexical_unit_ids': [], 'observation_ids': [], 'definition_candidates': [],
                  'sense_groups': [], 'sense_merge_status': 'pending_evidence',
                  'learning_priority': None}
              for g, s in db.execute('SELECT id,spelling FROM spelling_groups')}
    for unit, gid, pos in db.execute('SELECT id,group_id,pos_raw FROM lexical_units'):
        groups[gid]['lexical_unit_ids'].append(unit)
        if pos:groups[gid]['available_pos_raw'].add(pos)
    for oid,gid,dataset in db.execute('''SELECT o.id,u.group_id,o.dataset
        FROM observations o JOIN lexical_units u ON u.id=o.unit_id'''):
        groups[gid]['datasets'].add(dataset)
        groups[gid]['observation_ids'].append(oid)
    for did,gid,definition,source,locator in db.execute(
            'SELECT id,group_id,definition,source,locator FROM definition_candidates'):
        groups[gid]['definition_candidates'].append(
            {'id':did,'definition_en':definition,'source':source,'locator':locator})
    source_links=collections.defaultdict(list)
    for form,lemma,pos,evidence in db.execute('SELECT form_group,lemma_group,pos_raw,evidence_json FROM form_links'):
        if form==lemma:continue
        source_links[form].append({'lemma_group_id':lemma,'lemma':groups[lemma]['spelling'],
                                  'pos_raw':pos,'evidence':json.loads(evidence)})
    inflections=[]
    for row in groups.values():
        row['available_pos_raw']=sorted(row['available_pos_raw'])
        row['datasets']=sorted(row['datasets'])
        row['form_links']=source_links.get(row['id'],[])
        # A suffix is only an annotation. A source-provided link is required.
        word=row['spelling']
        linked=source_links.get(row['id'],[])
        if linked:
            regular=bool(re.search(r'(?:ing|s|es|ed)$',word,re.I))
            inflections.append({'group_id':row['id'],'spelling':word,
                'form_kind':'regular_suffix_candidate' if regular else 'other_inflection_candidate',
                'linked_lemmas':linked,'intended_learning_phase':'after_base_word',
                'semantic_equivalence':'pending_sense_check',
                'note':'Confirm the same meaning before treating this as an inflection. Independent noun/adjective senses remain available.'})
    # All entries remain usable; no frequency shortlist and no corpus-based removal.
    full=sorted(groups.values(),key=lambda r:r['spelling'])
    write_jsonl(out/'full_vocabulary_pool.jsonl',full)
    write_jsonl(out/'inflection_candidates.jsonl',inflections)
    with (out/'full_vocabulary_pool.csv').open('w',newline='',encoding='utf-8-sig') as stream:
        writer=csv.writer(stream)
        writer.writerow(['spelling','available_pos_raw','source_observations','linked_form_candidate','sense_merge_status'])
        for row in full:
            writer.writerow([row['spelling'],'|'.join(row['available_pos_raw']),len(row['observation_ids']),
                             bool(row['form_links']),row['sense_merge_status']])
    # Fixed hash sampling checks the format; it creates no teaching order.
    sample=sorted(full,key=lambda r:identity(['format_sample_v1',r['id']]))[:50]
    write_jsonl(out/'sample_50.jsonl',sample)
    for filename in ['priority_base.jsonl','vocabulary_triage.jsonl','vocabulary_triage.csv','review_sample.csv']:
        (out/filename).unlink(missing_ok=True)
    return {'full_pool':len(full),'inflection_candidates_for_later':len(inflections),
            'format_sample':len(sample),'priority_list_created':False,
            'semantic_merging':'pending evidence; source lexical units and definitions retained'}


def phrase_list(path):
    records = []
    for table_no, table in enumerate(Document(path).tables, 1):
        for row_no, row in enumerate(table.rows, 1):
            cells = [tidy(c.text) for c in row.cells]
            if len(cells) < 7 or not cells[0].isdigit():
                continue
            records.append({'id':identity(['PHRASE',table_no,row_no]),'category':'multiword_expression',
                'expression':cells[1], 'integrated_rank':int(cells[0]),'frequency_per_100_million_raw':cells[2],
                'genre_ratings':dict(zip(['spoken_general','written_general','written_academic'],cells[3:6])),
                'source_example':cells[6], 'source':'PHRASE List; BNC',
                'locator':{'file':path.name,'table':table_no,'row':row_no},'status':'extracted_needs_review'})
    return records


def phave(path):
    records = []
    current = None
    for page_no,page in enumerate(fitz.open(path),1):
        text=re.sub(r'(?m)^(\d{3})\.\s*\n\s*([A-Z][A-Z ()/-]+)',r'\1. \2',page.get_text())
        for raw in text.splitlines():
            line = tidy(raw)
            if not line:continue
            match = re.fullmatch(r'(\d+)\.\s+([A-Z][A-Z ()/-]+)',line)
            if match:
                current={'id':identity(['PHaVE',match[1]]),'expression':match[2], 'source_rank':int(match[1]),
                    'category':'phrasal_verb','source':'PHaVE; COCA','source_pages':[page_no],
                    'source_body_lines':[],'status':'extracted_needs_sense_segmentation'}
                records.append(current)
            elif current:
                current['source_body_lines'].append({'page':page_no,'text':line})
                if page_no not in current['source_pages']:current['source_pages'].append(page_no)
    for entry in records:
        senses=[]
        for line in entry['source_body_lines']:
            marker=re.match(r'^(\d+)\.\s+(.*)',line['text'])
            if marker:
                senses.append({'source_sense_number':int(marker[1]),'lines':[marker[2]],'pages':[line['page']]})
            elif senses:
                senses[-1]['lines'].append(line['text'])
                if line['page'] not in senses[-1]['pages']:senses[-1]['pages'].append(line['page'])
        for sense in senses:
            content=' '.join(sense['lines'])
            share=re.search(r'\((\d+(?:\.\d+)?)\s*%\)',content)
            sense['definition_en']=content[:share.start()].strip() if share else None
            sense['source_percentage']=float(share[1]) if share else None
            sense['source_example_text']=content[share.end():].strip() if share else None
            sense['status']='parsed_needs_review' if share else 'parse_incomplete'
        entry['senses']=senses
        entry['status']='parsed_needs_review'
    return records


def idioms(path):
    records=[]
    current=None
    # Physical pages 7-107 correspond to printed Part 1 pages 1-101.
    for page_no,page in enumerate(fitz.open(path),1):
        if not 7 <= page_no <=107:continue
        midpoint=page.rect.width/2
        lines=[line for b in page.get_text('dict')['blocks'] if 'lines' in b for line in b['lines']]
        for column in [0,1]:
            selected=[l for l in lines if (l['bbox'][0]>=midpoint)==bool(column)]
            for line in sorted(selected,key=lambda l:l['bbox'][1]):
                text=tidy(''.join(s['text'] for s in line['spans']))
                spans=line['spans']
                heading=(text.isupper() and len(text)>2 and
                         any('Bold' in s['font'] and 8.5 <= s['size'] <=10 for s in spans))
                if not text or text.isdigit():continue
                if heading:
                    # Adjacent bold lines with no intervening body are a wrapped heading.
                    if current and not current['body_lines']:
                        current['expression']+=' '+text
                        continue
                    current={'id':identity(['In the Loop',page_no,column,line['bbox'][1]]),
                        'expression':text,'category':'idiom','source':'In the Loop',
                        'locator':{'file':path.name,'page':page_no,'column':column+1},
                        'body_lines':[], 'status':'extracted_needs_definition_example_segmentation'}
                    records.append(current)
                elif current:
                    current['body_lines'].append({'page':page_no,'text':text})
    return records


def dialogs(path):
    doc=fitz.open(path)
    source=path.name
    everyday='everyday_full' in source
    first_page=6 if everyday else (8 if 'state_dialogs' in source else 7)
    units=[]
    current_id=None
    title=None
    for page_no,page in enumerate(doc,1):
        if page_no<first_page:continue
        text=page.get_text(sort=True).replace('\x07','').replace('\u00ad','')
        titles=re.findall(r'Dialogue\s+(\d+[-.]\d+)\s*:\s*([^\n]+)',text,re.I) if everyday else re.findall(r'DIALOG\s+(\d+)\s*\n\s*([^\n]+)',text)
        if titles:
            current_id,title=titles[0]
            current_id=current_id.replace('.','-')
        if current_id is None:continue
        text=re.split(r'LANGUAGE NOTES|Language Notes|Language notes',text,maxsplit=1)[0]
        text=re.sub(r'Dialogue\s+\d+[-.]\d+\s*:[^\n]*','',text,flags=re.I)
        text=re.sub(r'DIALOG\s+\d+\s*\n[^\n]*','',text)
        turns=[]
        for raw_line in text.splitlines():
            line=tidy(raw_line)
            if not line or line.isdigit():continue
            speaker=re.match(r'^([A-Za-z][A-Za-z .’\'-]{0,30}):\s*(.*)$',line)
            if speaker:
                turns.append({'speaker':speaker[1],'text':speaker[2]})
            elif turns and not re.match(r'^[A-Z]\.\s*\(',line):
                turns[-1]['text']+=' '+line
        for index,turn in enumerate(turns):
            utterance=tidy(turn['text'])
            if not utterance:continue
            units.append({'id':identity([source,page_no,index]),'category':'dialogue_turn',
                'text':utterance,'speaker':turn['speaker'],'dialogue_id':current_id,'topic':title,
                'previous_turn':tidy(turns[index-1]['text']) if index else None,
                'next_turn':tidy(turns[index+1]['text']) if index+1<len(turns) else None,
                'locator':{'file':source,'page':page_no},
                'status':'candidate_needs_review','short_phrase_candidate':len(utterance.split())<=20})
    return units


def group_expressions(records, field):
    groups={}
    for row in records:
        # Keep capitalization and punctuation, and all distinct source occurrences.
        key=tidy(row[field])
        if key not in groups:groups[key]={'text':key,'occurrence_ids':[],'status':'candidate_needs_review'}
        groups[key]['occurrence_ids'].append(row['id'])
    return list(groups.values())


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage2',type=Path,required=True)
    parser.add_argument('--raw',type=Path,required=True)
    parser.add_argument('--converted',type=Path,default=Path('converted'))
    parser.add_argument('--out',type=Path,default=Path('output'))
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True)
    db=sqlite3.connect(f'file:{args.stage2.resolve()}?mode=ro',uri=True)
    stats={'vocabulary':dict(vocabulary(db,args.out))}
    db.close()
    phrase=phrase_list(args.converted/'schmitt_01.docx')
    pv=phave(args.raw/'schmitt_00.pdf')
    idiom=idioms(args.raw/'state_loop_full.pdf')
    turns=[]
    for file in ['state_dialogs_full.pdf','state_more_full.pdf','state_everyday_full.pdf']:
        subset=dialogs(args.raw/file);turns+=subset
        stats[file]={'dialogues_detected':len({r['dialogue_id'] for r in subset}),'turns':len(subset)}
    for name,records in [('phrase_list',phrase),('phave',pv),('idioms',idiom),('dialogue_turns',turns)]:
        write_jsonl(args.out/(name+'.jsonl'),records);stats[name]=len(records)
    multi=group_expressions(phrase+pv+idiom,'expression')
    utterances=group_expressions(turns,'text')
    write_jsonl(args.out/'expression_index.jsonl',multi)
    write_jsonl(args.out/'utterance_index.jsonl',utterances)
    stats['distinct_expression_headings']=len(multi)
    stats['distinct_dialogue_turns']=len(utterances)
    stats['review_status']='Automatic extraction candidates; all require content review. No semantic deduplication.'
    (args.out/'summary.json').write_text(json.dumps(stats,ensure_ascii=False,indent=2))
    print(json.dumps(stats,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
