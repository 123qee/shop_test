# -*- coding: utf-8 -*-
"""Prepare child hoodie candidates; final garment construction requires visual review."""
import json,re,collections,hashlib
from pathlib import Path
from urllib.parse import unquote,urlparse,parse_qs
ROOT=Path(__file__).resolve().parent
decisions=json.loads((ROOT/'visual-decisions.json').read_text()) if (ROOT/'visual-decisions.json').exists() else {}
base=json.loads((ROOT/'baseline-amazon.json').read_text());old={r['asin'] for r in base}
def key(u):
    if 'wsrv.nl' in u:u=parse_qs(urlparse(u).query).get('url',[u])[0]
    return re.sub(r'_AC_[A-Z0-9,]+_','',unquote(u))
oldimages={key(r.get('mainImage','')) for r in base};seen=set();owners={};out=[];rejected=[]
saved=json.loads((ROOT/'ingest-results.json').read_text()) if (ROOT/'ingest-results.json').exists() else {}
plan=json.loads((ROOT/'detail-plan.json').read_text())
plan.sort(key=lambda r:(0 if saved.get(r['asin'],{}).get('state')=='saved' and decisions.get(r['asin'],{}).get('status')=='pass' else 1))
for item in plan:
    a=item['asin'];f=ROOT/'observed'/(a+'.json')
    if not f.exists():continue
    p=json.loads(f.read_text());raw=p.setdefault('raw',{});title=p.get('title','');facts=raw.get('observedProductFacts','') or '';vv=p.get('variants',[]);reason=''
    allids=sorted({v.get('sourceSkuId','') for v in vv if v.get('sourceSkuId')});family=hashlib.sha256('|'.join(allids).encode()).hexdigest()
    selected=next((v for v in vv if v.get('sourceSkuId')==a),None)
    color=(selected or {}).get('options',{}).get('Color') or raw.get('observedSelectedColor')
    style=(selected or {}).get('options',{}).get('Style')
    if color and any(v.get('options',{}).get('Color')==color for v in vv):vv=[v for v in vv if v.get('options',{}).get('Color')==color and (not style or v.get('options',{}).get('Style')==style)]
    if len(vv)==1 and not vv[0].get('options',{}).get('Size'):
        observed=raw.get('observedSelectedSize')
        if not observed:
            match=re.search(r'\bGr\.\s*(\d{2,3}(?:/\d{2,3})?)\b|\bSize\s+(\d{2,3})\b|\b(\d{1,2}(?:\s*[-/]\s*\d{1,2})?\s*(?:Years|Jahre))\b|,\s*(S|M|L|XL|XXL)\s*$',title,re.I)
            if match:
                observed=next(g for g in match.groups() if g)
                raw['sourceSizeRecoveredFromObservedTitle']={'size':observed,'title':title}
        if observed and not re.search('select|choose|wählen|auswählen',observed,re.I):
            vv[0].setdefault('options',{})['Size']=observed;raw['sourceSizeRecoveredFromObservedLabel']=True
    sizes=sorted({str(v.get('options',{}).get('Size','')) for v in vv});fits=sorted({v.get('options',{}).get('Fit Type') for v in vv if v.get('options',{}).get('Fit Type')})
    child_sizes=any(re.search(r'\b(?:[2-9]|1[0-6])\s*[-/]?\s*(?:\d+\s*)?(?:years?|jahre|ans|y\b)|\b(?:[89]\d|1[0-6]\d|17[0-6])\b',s,re.I) for s in sizes)
    if decisions.get(a,{}).get('status')=='excluded':reason=decisions[a].get('reason','Visual exclusion')
    elif a in old:reason='Already collected ASIN'
    elif p.get('source')!='amazon' or p.get('sourceProductId')!=a:reason='Source mismatch'
    elif not p.get('images') or not vv or '' in sizes:reason='Missing primary image or source sizes'
    elif fits and any(not re.search('kids|youth|child|boys|girls|baby|toddler',v,re.I) for v in fits):reason='Adult fit options remain'
    elif not fits and not child_sizes and not re.search('kids|child|boys|girls|kinder|jungen|mädchen|junior|baby|youth',title+' '+json.dumps(p.get('attributes',{})),re.I):reason='Missing child age evidence'
    elif re.search(r"\bmen'?s\b|\bwomen'?s\b|raincoat|softshell|windbreaker|puffer|padded|quilt|sherpa|teddy|plush|trench|sleeveless|bathrobe|jumpsuit|pyjama|pajama|personalisi|personalis|cropped|embroid|without hood|ohne kapuze|full.face|mask",title,re.I):reason='Outside basic child hooded sweatshirt scope'
    elif not (ROOT/'visual-review'/(a+'.jpg')).exists():reason='Image pending or unavailable'
    im=key(p['images'][0]) if p.get('images') else ''
    if not reason and (im in seen or im in oldimages):reason='Duplicate primary image'
    ids={v.get('sourceSkuId') for v in vv if v.get('sourceSkuId') and not v['sourceSkuId'].startswith('MC_Assembly_')}
    if not reason and ids.intersection(old):reason='Selected design/color already collected at another size'
    if not reason and any(s in owners for s in ids):reason='Same selected color/design and size family'
    if reason:rejected.append({'asin':a,'reason':reason});continue
    p['variants']=vv;raw.update(collectionTask='amazon-de-kids-hoodies-200-20261127',candidateCategory='kids-hoodie',selectedStyleScope={'color':color,'style':style},retainedVariantCount=len(vv),familyFingerprint=family,ageEvidence={'fitTypes':fits,'sizes':sizes})
    out.append({'asin':a,'collected':p,'sizes':sizes,'color':color,'family':family,'title':title});seen.add(im)
    for s in ids:owners[s]=a
(ROOT/'review-records.json').write_text(json.dumps(out,ensure_ascii=False,indent=2));(ROOT/'rejected-candidates.json').write_text(json.dumps(rejected,ensure_ascii=False,indent=2))
print(json.dumps({'observed':len(list((ROOT/'observed').glob('*.json'))),'reviewable':len(out),'rejected':dict(collections.Counter(r['reason'] for r in rejected))},ensure_ascii=False))
