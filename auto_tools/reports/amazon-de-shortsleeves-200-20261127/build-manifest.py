# -*- coding: utf-8 -*-
"""Verify the 200 new records and both tracked batches; export user-readable lists."""
import json,sqlite3,re,collections,urllib.request
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from urllib.parse import urlparse,parse_qs,unquote
ROOT=Path(__file__).resolve().parent
load=lambda n:json.loads((ROOT/n).read_text())
selected=load('selected-200-source-records.json');results=load('ingest-results.json');batches=load('batches.json');baseline=load('baseline-amazon.json');run=load('run.json')
assert len(selected)==len(results)==200 and all(r['state']=='saved' for r in results.values())
assert len({r['id'] for r in results.values()})==200
old_ids={r['id'] for r in baseline};old_asins={r['asin'] for r in baseline}
db=sqlite3.connect(f'file:{ROOT.parents[1]/"server/data/app.db"}?mode=ro',uri=True)
def key(u):
    if 'wsrv.nl' in u:u=parse_qs(urlparse(u).query).get('url',[u])[0]
    return re.sub(r'_AC_[A-Z0-9,]+_','',unquote(u))
old_images={key(r.get('mainImage','')) for r in baseline};image_keys=set();prints=set();variant_owners={};manifest=[];full=[]
reviewed=set(load('visual-reviewed-asins.json'))
for source in selected:
    a=source['asin'];category=source['category'];pid=results[a]['id']
    row=db.execute('select created_at,status,collected,grouping,edited,joom_product_id,template_confirmed from products where id=?',(pid,)).fetchone()
    assert row and not row[4] and not row[5] and not row[6]
    created,status,raw,grouping=row[:4];p=json.loads(raw);grouping=json.loads(grouping)
    assert pid not in old_ids and a not in old_asins
    assert datetime.fromisoformat(created.replace('Z','+00:00'))>=datetime.fromisoformat(run['started_at'])
    assert p['source']=='amazon' and p['sourceProductId']==a and p['sourceUrl']=='https://www.amazon.de/dp/'+a
    assert p['raw']['collectionTask']=='amazon-de-shortsleeves-200-20261127' and p['raw']['collectionReview']['status']=='qualified'
    assert a in reviewed and (ROOT/'visual-review'/(a+'.jpg')).exists()
    assert p['images'] and p['variants'] and all(v.get('options',{}).get('Size') for v in p['variants'])
    for v in p['variants']:
        fit=v.get('options',{}).get('Fit Type','')
        if fit:assert bool(re.search('kids|youth|child|boys|girls|baby|toddler',fit,re.I))==(category=='kids-short'),(a,fit)
        sku=v.get('sourceSkuId','')
        if sku and not sku.startswith('MC_Assembly_'):
            assert sku not in variant_owners or variant_owners[sku]==a,(a,variant_owners.get(sku))
            variant_owners[sku]=a
    if category=='kids-short':assert grouping['groupId']=='kids-short'
    else:assert grouping['groupId'] in ['short','men-short','women-short']
    im=key(p['images'][0]);assert im==key(source['collected']['images'][0]),a
    assert im not in image_keys and im not in old_images,a;image_keys.add(im)
    m=re.search(r'_CLa\|[^|]+\|([^|]+)\|',im)
    if m:
        printkey=(category,m[1]);assert printkey not in prints,a;prints.add(printkey)
    manifest.append({'number':len(manifest)+1,'id':pid,'asin':a,'category':category,'title':p['title'],'url':p['sourceUrl'],'observedDetailUrl':p['raw']['observedDetailUrl'],'batchId':batches[category],'image':p['images'][0],'imageCount':len(p['images']),'variantCount':len(p['variants']),'sizes':sorted({str(v['options']['Size']) for v in p['variants']}),'fitTypes':sorted({v['options']['Fit Type'] for v in p['variants'] if v['options'].get('Fit Type')}),'grouping':grouping,'createdAt':created})
    full.append({'id':pid,'status':status,'createdAt':created,'category':category,'grouping':grouping,'collected':p})
counts=dict(collections.Counter(r['category'] for r in manifest));assert counts=={'adult-short':100,'kids-short':100},counts
batch_results={}
for category,bid in batches.items():
    with urllib.request.urlopen('http://localhost:8787/api/collect/batches/'+bid,timeout=10) as r:d=json.load(r)
    assert d['total']==d['collected']==100 and d['pending']==d['failed']==d['duplicate']==0,d
    assert {r['productId'] for r in d['items']}=={r['id'] for r in manifest if r['category']==category}
    batch_results[category]=d
scope=db.execute("select count(*) from products where json_extract(collected,'$.source')='amazon' and json_extract(collected,'$.raw.collectionTask')='amazon-de-shortsleeves-200-20261127'").fetchone()[0]
assert scope==200,scope
now=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat()
audit={'completedAt':now,'source':'amazon.de','newCount':200,'adultShortSleeves':100,'kidsShortSleeves':100,'baselineExcluded':len(baseline),'observedCandidates':len(list((ROOT/'observed').glob('*.json'))),'rejectedCandidates':load('rejected-candidates.json'),'qualifiedReservesNotImported':len(load('review-records.json'))-200,'checks':{'databaseRoundTrip':True,'sourceAsinsUniqueAndNew':True,'primaryImagesAvailableAndVisuallyReviewed':True,'shortSleeveCrewneckStructureReviewed':True,'ageFitsAndSizesScoped':True,'compositePrintUrlsPreserved':True,'designDuplicatesReviewed':True,'nonMerchVariantFamiliesDistinct':True,'catalogGroupsReviewed':True,'twoBatchesCollected100Each':True,'published':False,'templatesConfirmed':False},'limits':['来源商品信息仅用于采集参考，不代表已验证销量。','保留来源尺码、价格和材质事实；未套用本厂成品尺寸或确认上架预设。','核验了主图及可见服装结构，未逐一检查每张附图和每个尺码的实时库存。']}
(ROOT/'qualified-200-manifest.json').write_text(json.dumps({'completedAt':now,'count':200,'categories':counts,'batches':batches,'products':manifest},ensure_ascii=False,indent=2))
(ROOT/'qualified-200-full-records.json').write_text(json.dumps(full,ensure_ascii=False,indent=2))
(ROOT/'quality-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2))
(ROOT/'batch-results.json').write_text(json.dumps(batch_results,ensure_ascii=False,indent=2))
lines=['Amazon.de 新增短袖200款','成人100款；童装100款。已核对主图、实际短袖结构、来源尺码版型和重复款。','仅本地采集入库，未上架；没有套用生产尺码或确认上架预设。','完成时间：'+now,'成人批次：'+batches['adult-short'],'童装批次：'+batches['kids-short'],'']
for r in manifest:
    lines.extend([f"{r['number']:03d}. {'成人短袖' if r['category']=='adult-short' else '童装短袖'} | {r['asin']} | {r['title']}",r['observedDetailUrl'],'库内ID：'+r['id'],''])
(ROOT/'德国短袖200款清单.txt').write_text('\n'.join(lines))
(ROOT/'resume-state.json').write_text(json.dumps({'state':'complete','completedAt':now,'qualifiedCount':200,'categories':counts,'batches':batches,'report':'qualified-200-manifest.json'},ensure_ascii=False,indent=2))
print(json.dumps({'newCount':200,'categories':counts,'batches':{c:{k:v for k,v in d.items() if k!='items'} for c,d in batch_results.items()},'checks':'passed'},ensure_ascii=False))
