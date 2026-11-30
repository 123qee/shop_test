# -*- coding: utf-8 -*-
"""Verify this completed batch against SQLite and export the reviewed 200 records."""
import json, sqlite3, re, collections
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from urllib.parse import unquote, urlparse, parse_qs
ROOT=Path(__file__).resolve().parent
snapshot=json.loads((ROOT/'checkpoint-current.json').read_text())
baseline=json.loads((ROOT/'baseline-amazon.json').read_text())
old_ids={x['id'] for x in baseline};old_asins={x['asin'] for x in baseline}
records=[r for r in snapshot['records'] if r['category']]
excluded=[r for r in snapshot['records'] if not r['category']]
assert len(records)==200 and len(excluded)==16
assert len({r['id'] for r in records})==200
assert len({r['collected']['sourceProductId'] for r in records})==200
db=sqlite3.connect(f'file:{ROOT.parents[1]/"server/data/app.db"}?mode=ro',uri=True)
def image_key(u):
    if 'wsrv.nl' in u:u=parse_qs(urlparse(u).query).get('url',[u])[0]
    return re.sub(r'_AC_[A-Z0-9,]+_', '',unquote(u))
image_ids=set(); overlays=set(); variant_owners={}; manifest=[]
for r in records:
    p=r['collected'];a=p['sourceProductId']
    assert r['id'] not in old_ids and a not in old_asins
    assert p['source']=='amazon' and p['sourceUrl']=='https://www.amazon.de/dp/'+a
    assert p['images'] and p['variants']
    assert all(v.get('options',{}).get('Size') for v in p['variants'])
    assert (ROOT/'visual-review'/(a+'.jpg')).exists(),a
    key=image_key(p['images'][0]);assert key not in image_ids,a;image_ids.add(key)
    assert key not in {image_key(b.get('mainImage','')) for b in baseline}
    m=re.search(r'_CLa\|[^|]+\|([^|]+)\|',key)
    if m:
        k=(r['category'],m[1]);assert k not in overlays,a;overlays.add(k)
    for v in p['variants']:
        sku=v.get('sourceSkuId','')
        # Merch assembly IDs identify blank garments shared by distinct print designs.
        if sku and not sku.startswith('MC_Assembly_'):
            assert sku not in variant_owners or variant_owners[sku]==a,(a,variant_owners.get(sku))
            variant_owners[sku]=a
    raw,edited,joom,group,confirmed=db.execute('select collected,edited,joom_product_id,grouping,template_confirmed from products where id=?',(r['id'],)).fetchone()
    current=json.loads(raw);group=json.loads(group)
    assert not edited and not joom and not confirmed
    assert current==p and p['raw']['collectionReview']['status']=='qualified'
    assert not group['groupId'].startswith('kids-')
    assert group['groupId'].endswith('sweat' if r['category']=='adult-crew-sweatshirt' else 'top')
    manifest.append({'number':len(manifest)+1,'id':r['id'],'asin':a,'category':r['category'],'title':p['title'],'url':p['sourceUrl'],'image':p['images'][0],'imageCount':len(p['images']),'variantCount':len(p['variants']),'sizes':sorted({v['options']['Size'] for v in p['variants']}),'createdAt':r['createdAt'],'grouping':group,'reviewStatus':'qualified'})
for r in excluded:
    assert r['qualityExclusion'] and r['collected']['raw']['collectionReview']['status']=='excluded'
counts=dict(collections.Counter(x['category'] for x in manifest))
assert counts=={'adult-long-sleeve':120,'adult-crew-sweatshirt':80},counts
now=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat()
audit={'completedAt':now,'source':'amazon.de','target':200,'qualifiedCount':200,'rawNewRecords':len(snapshot['records']),'excludedCount':len(excluded),'categories':counts,'baselineExcluded':len(baseline),'checks':{'databaseRoundTrip':True,'uniqueAsins':True,'uniqueMainImages':True,'uniqueCompositePrintAssetsPerCategory':True,'nonMerchVariantFamiliesDistinct':True,'primaryImagesDownloadedAndVisuallyReviewed':True,'adultSizesPresent':True,'adultLongSleeveOrCrewneckVisualReview':True,'published':False,'templatesConfirmed':False},'imageRepairs':len(list((ROOT/'image-repair-backups').glob('*.json'))),'sizeRepairs':len(list((ROOT/'variant-repair-backups').glob('*.json'))),'excluded':[{'id':r['id'],'asin':r['collected']['sourceProductId'],'title':r['collected']['title'],'reason':r['qualityExclusion']} for r in excluded],'limits':['按来源款式和服装结构采集，不代表已验证销量；来源材质及个别属性仍以生产确认结果为准。','16条未通过复核的候选记录保留在原始库并标记excluded，不计入200款。','仅核验主图可用性和成品外观，未逐一核验每张附图及每个尺码的库存。']}
(ROOT/'qualified-200-manifest.json').write_text(json.dumps({'completedAt':now,'count':200,'categories':counts,'products':manifest},ensure_ascii=False,indent=2))
(ROOT/'qualified-200-full-records.json').write_text(json.dumps(records,ensure_ascii=False,indent=2))
(ROOT/'quality-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2))
lines=['Amazon.de 成人款采集完成','通过复核并入库：200款（长袖120款、圆领卫衣80款）','原始候选入库216条，其中16条未通过复核，已标记排除；不计入200款。','已核对主图、成人尺码、实际结构及重复款。仅保存本地商品库，未上架。','完成时间：'+now,'']
for x in manifest:
    lines.extend([f"{x['number']:03d}. {'长袖' if x['category']=='adult-long-sleeve' else '圆领卫衣'} | {x['asin']} | {x['title']}",x['url'],'库内ID：'+x['id'],''])
(ROOT/'成人200款清单.txt').write_text('\n'.join(lines))
(ROOT/'resume-state.json').write_text(json.dumps({'state':'complete','completedAt':now,'qualifiedCount':200,'rawNewRecords':216,'excludedCount':16,'categories':counts,'report':'qualified-200-manifest.json'},ensure_ascii=False,indent=2))
print(json.dumps({'qualifiedCount':200,'rawNewRecords':216,'excludedCount':16,'categories':counts,'checks':'passed','manifest':str(ROOT/'qualified-200-manifest.json')},ensure_ascii=False))
