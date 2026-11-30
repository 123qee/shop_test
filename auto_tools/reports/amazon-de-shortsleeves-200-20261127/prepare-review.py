# -*- coding: utf-8 -*-
"""Prepare adult/kids short-sleeve source records, retaining original observations."""
import json,re,collections,sys
from pathlib import Path
from urllib.parse import urlparse,parse_qs,unquote
ROOT=Path(__file__).resolve().parent
baseline=json.loads((ROOT/'baseline-amazon.json').read_text());old={r['asin'] for r in baseline}
plan=json.loads((ROOT/'detail-plan.json').read_text())
visual=json.loads((ROOT/'visual-exclusions.json').read_text()) if (ROOT/'visual-exclusions.json').exists() else {}
def imgkey(u):
    if 'wsrv.nl' in u:u=parse_qs(urlparse(u).query).get('url',[u])[0]
    return re.sub(r'_AC_[A-Z0-9,]+_','',unquote(u))
old_images={imgkey(x.get('mainImage','')) for x in baseline};seen_asins=set();seen_prints=set();owners={};accepted=[];rejected=[]
for item in plan:
    a=item['asin'];f=ROOT/'observed'/(a+'.json')
    if not f.exists():continue
    p=json.loads(f.read_text());category=item['category'];reason='';raw=p.setdefault('raw',{});title=p.get('title','');facts=raw.get('observedProductFacts','') or ''
    variants=p.get('variants',[]);fit_types=sorted({v.get('options',{}).get('Fit Type') for v in variants if v.get('options',{}).get('Fit Type')})
    raw.setdefault('capturedAllVariantCount',len(variants));raw.setdefault('capturedAllFitTypes',fit_types)
    if fit_types:
        variants=[v for v in variants if bool(re.search(r'kids|youth|child|boys|girls|baby|toddler',v.get('options',{}).get('Fit Type',''),re.I))==(category=='kids-short')]
    sizes=sorted({str(v.get('options',{}).get('Size','')) for v in variants})
    if a in old or a in seen_asins:reason='Already collected ASIN'
    elif p.get('source')!='amazon' or p.get('sourceProductId')!=a or p.get('sourceUrl')!='https://www.amazon.de/dp/'+a:reason='Source mismatch'
    elif not p.get('images') or not variants or '' in sizes:reason='Missing source image or size options'
    elif re.search(r'long.sleeve|langarm|sweatshirt|hoodie|polo|sleeveless|tank.top|nightdress|pyjama|pajama|personalisi|personalis|customis|pack of [2-9]|multipack|[2-9].pack',title,re.I):reason='Outside printed single short-sleeve crewneck scope'
    elif re.search(r'Sleeve type\s+(?:Long Sleeve|Langarm)|Neck style\s+(?:Hooded|V.Neck)|Closure type\s+Button',facts,re.I):reason='Source facts indicate incompatible sleeve, collar, or buttons'
    elif category=='kids-short' and not fit_types and not re.search(r'kids|child|boys|girls|youth|kinder|jungen|mädchen|maedchen|junior',title+' '+json.dumps(p.get('attributes',{})),re.I):reason='Missing reliable child age evidence'
    elif category=='adult-short' and not fit_types and all(re.fullmatch(r'(?:[8-9]\d|1[0-7]\d)',s) for s in sizes):reason='Only child height sizes were observed'
    elif not (ROOT/'visual-review'/(a+'.jpg')).exists():reason='Main image unavailable for visual review'
    elif a in visual:reason=visual[a]
    main=imgkey(p['images'][0]) if p.get('images') else ''
    comp=re.search(r'_CLa\|[^|]+\|([^|]+)\|',main)
    design=(category,comp[1] if comp else main)
    non_merch={v.get('sourceSkuId') for v in variants if v.get('sourceSkuId') and not v['sourceSkuId'].startswith('MC_Assembly_')}
    if not reason and main in old_images:reason='Main image already exists in baseline'
    if not reason and design in seen_prints:reason='Duplicate design image within age group'
    if not reason and any(s in owners for s in non_merch):reason='Duplicate non-Merch variant family'
    if reason:rejected.append({'asin':a,'category':category,'reason':reason});continue
    retained_fits=sorted({v.get('options',{}).get('Fit Type') for v in variants if v.get('options',{}).get('Fit Type')})
    p['variants']=variants;raw.update(candidateCategory=category,collectionTask='amazon-de-shortsleeves-200-20261127',retainedVariantCount=len(variants),ageScopeFiltered=True,ageEvidence={'fitTypes':retained_fits,'sizes':sizes})
    accepted.append({'asin':a,'category':category,'collected':p,'sizeEvidence':sizes,'fitTypes':retained_fits})
    seen_asins.add(a);seen_prints.add(design)
    for s in non_merch:owners[s]=a
(ROOT/'review-records.json').write_text(json.dumps(accepted,ensure_ascii=False,indent=2))
(ROOT/'rejected-candidates.json').write_text(json.dumps(rejected,ensure_ascii=False,indent=2))
if '--final' in sys.argv:
    selected=[]
    for category in ['adult-short','kids-short']:
        group=[r for r in accepted if r['category']==category]
        assert len(group)>=100,(category,len(group))
        selected+=group[:100]
    (ROOT/'selected-200-source-records.json').write_text(json.dumps(selected,ensure_ascii=False,indent=2))
print(json.dumps({'observed':len(list((ROOT/'observed').glob('*.json'))),'reviewable':dict(collections.Counter(x['category'] for x in accepted)),'rejected':dict(collections.Counter(x['reason'] for x in rejected))},ensure_ascii=False))
