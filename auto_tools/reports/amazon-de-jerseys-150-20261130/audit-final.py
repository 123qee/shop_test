import json,sqlite3,re,collections,datetime
from pathlib import Path
ROOT=Path(__file__).resolve().parent
plan=json.loads((ROOT/'final-review-plan.json').read_text())
baseline=json.loads((ROOT/'baseline-amazon.json').read_text())
old_ids={x['id'] for x in baseline};old_asins={x['asin'] for x in baseline}
db=sqlite3.connect('file:'+str(ROOT.parents[1]/'server/data/app.db')+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
manifest=[];exclusions=[];seen=set();errors=[]
for item in plan:
 row=db.execute('SELECT * FROM products WHERE id=?',(item['id'],)).fetchone();p=json.loads(row['collected']);g=json.loads(row['grouping']);review=p['raw']['collectionReview']
 assert row['id'] not in old_ids and p['sourceProductId'] not in old_asins
 assert not row['edited'] and not row['joom_product_id'] and row['status']=='collected'
 assert not row['template_id'] and not row['template_confirmed']
 assert review['status']==item['status'] and p['raw']['collectionTask']=='amazon-de-jerseys-150-20261130'
 if item['status']=='excluded':exclusions.append({'id':row['id'],'asin':item['asin'],'title':p['title'],'reason':item['reason']});continue
 assert p['source']=='amazon' and item['asin'] in p['sourceUrl']
 assert g['groupId']==item['groupId'] and g['material']=='polyester'
 assert re.search(r'polyester|poliestere',p['attributes']['Material composition'],re.I) and not re.search(r'cotton|baumwoll|cotone|algod',p['attributes']['Material composition'],re.I)
 assert review['shortSleeve'] and (ROOT/'visual-review'/(item['asin']+'.jpg')).exists() and p['images']
 assert len(p['variants'])==item['retainedVariantCount'] and p['variants']
 for v in p['variants']:
  if v['sourceSkuId'] in seen:errors.append('Duplicate retained SKU: '+v['sourceSkuId'])
  seen.add(v['sourceSkuId'])
  assert not re.search(r'long|lang|pack[^\d]*[2-9]|[2-9][^a-z]*pack',str(v.get('options',{}).get('Size','')),re.I)
 manifest.append({'number':len(manifest)+1,'id':row['id'],'asin':item['asin'],'title':p['title'],'sourceUrl':p['sourceUrl'],'sport':item['sport'],'groupId':g['groupId'],'materialComposition':p['attributes']['Material composition'],'selectedStyle':item['scope'],'sourceSizes':list(dict.fromkeys(v.get('options',{}).get('Size','来源未标明') for v in p['variants'])),'variantCount':len(p['variants']),'sizeNeedsConfirmation':item['sizeNeedsConfirmation'],'sourcePrice':p.get('price'),'primaryImage':p['images'][0],'published':False})
assert len(manifest)==150 and len(exclusions)==25 and not errors
audit={'verifiedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'qualified':len(manifest),'excluded':len(exclusions),'candidateRecords':len(plan),'sports':dict(collections.Counter(x['sport'] for x in manifest)),'groups':dict(collections.Counter(x['groupId'] for x in manifest)),'material':'来源明确标注聚酯纤维/涤纶，未发现含棉成分','sourceAsinsUnique':len({x['asin'] for x in manifest})==150,'retainedVariants':len(seen),'retainedSkuIdsUnique':True,'baselineAsinOverlap':0,'allPrimaryImagesVisuallyReviewed':True,'allUnpublished':True,'allUnedited':True,'allTemplatesUnconfirmed':True,'sizeNeedsConfirmation':sum(x['sizeNeedsConfirmation'] for x in manifest),'sourcePriceMissing':sum(not x['sourcePrice'] for x in manifest),'sourceVariantPrices':'保留插件采集的来源价格；部分变体沿用页面价格，未作为逐SKU实时价格校验','errors':errors}
(ROOT/'qualified-150-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
(ROOT/'excluded-25.json').write_text(json.dumps(exclusions,ensure_ascii=False,indent=2))
(ROOT/'quality-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2))
labels={'football-and-team-training':'足球及团队训练','baseball':'棒球','basketball':'篮球短袖热身','rugby':'橄榄球','american-football':'美式橄榄球','handball':'手球'}
lines=['德国站非棉短袖球服采集清单','有效150款；足球及团队训练118款，其他球服32款。','175条候选已入库；25条重复/相近/Polo/备选记录已标记排除，不计有效款数。','全部未发布，未确认生产模板。9款来源仅标均码，已标记尺码待确认；不编造尺码表。','价格保留来源采集值，部分SKU沿用页面价格，未逐SKU核价。','']
for x in manifest:
 lines.extend([f"{x['number']:03d}. [{labels[x['sport']]}] {x['title']}",f"ASIN: {x['asin']} | 母库ID: {x['id']}",f"材质: {x['materialComposition']} | 尺码: {', '.join(x['sourceSizes'])}"+('（来源均码，待确认）' if x['sizeNeedsConfirmation'] else ''),x['sourceUrl'],''])
(ROOT/'采集清单.txt').write_text('\n'.join(lines))
print(json.dumps(audit,ensure_ascii=False,indent=2))
