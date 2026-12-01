import json,sqlite3,collections,datetime,hashlib
from pathlib import Path
R=Path(__file__).resolve().parent
read=lambda f:json.loads((R/f).read_text())
plan=read('final-review-plan.json');pre=read('preflight-result.json');run=read('run.json');db=sqlite3.connect('file:'+str(R.parent.parent/'server/data/app.db')+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
qualified=[];excluded=[];errors=[]
for item in plan:
 row=db.execute('select * from products where id=?',(item['id'],)).fetchone();p=json.loads(row['collected']);review=p.get('raw',{}).get('collectionReview',{});good=item['status']=='qualified'
 assert row['status']==('collected' if good else 'discarded')
 assert not row['edited'] and not row['joom_product_id'] and not row['template_id'] and not row['template_confirmed']
 assert not db.execute('select 1 from joom_shop_listings where product_id=? limit 1',(item['id'],)).fetchone()
 assert p['sourceProductId']==item['asin'] and review['status']==item['status']
 assert review['materialComposition']==item['composition']
 assert (R/'original-record-backups'/(item['id']+'.json')).exists()
 if good:
  assert p['variants']==item['variants']
  assert all(v['options'].get(k)==val for v in p['variants'] for k,val in item['scope'].items())
  assert review['hood'] and review['pieces']==2 and review['solidBase'] and review['localizedPrint']
  assert review['topZipper'] or review['topPockets']==False
  if item['materialNeedsConfirmation']:assert '棉含量待核实' in p['attributes']['面料复核'] and '棉含量待核实' in p['description']
  qualified.append({**item,'price':p.get('price'),'verifiedDbStatus':row['status']})
 else:excluded.append(item)
assert len(qualified)==150 and len(excluded)==68
assert len({x['imageAsset'] for x in qualified})==150
assert len({x['asin'] for x in qualified})==150
assert not pre['baselineSkuOverlaps'] and not pre['duplicateIssues']
now=datetime.datetime.now(datetime.timezone.utc).isoformat()
audit={'verifiedAt':now,'qualifiedActive':150,'excludedRecoverableDiscarded':68,'published':0,'edited':0,'templateConfirmed':0,'materialNeedsConfirmation':sum(x['materialNeedsConfirmation'] for x in qualified),'sizeNeedsConfirmation':sum(x['sizeNeedsConfirmation'] for x in qualified),'retainedVariants':sum(len(x['variants']) for x in qualified),'sourceAsinsUnique':150,'primaryImagesUnique':150,'baselineSkuOverlaps':0,'interStyleSkuOverlaps':0,'backups':218,'missingSourcePrices':sum(not x['price'] for x in qualified),'errors':errors}
(R/'quality-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2))
(R/'final-150-manifest.json').write_text(json.dumps(qualified,ensure_ascii=False,indent=2))
lines=['# 德国站童装连帽卫衣套装：150款色','',f'复核时间：{now}。采集箱有效150款色，未发布。同图不同底色分别计款，尺码不重复计数。','',f'面料比例或原文异常待核实：{audit["materialNeedsConfirmation"]}款，仅作印花参考；尺码待核实：{audit["sizeNeedsConfirmation"]}款。原站明确比例按原文保留。套头上衣原图无袋；拉链上衣允许有袋。裤子口袋不受此限制。','',f'68条重复或不符合要求的候选已移入可恢复废弃箱，保留原始备份与排除理由。','', '|序号|Amazon.de来源|原站颜色标签|成分及核实状态|尺码数|本地商品ID|','|---|---|---|---|---|---|']
for i,x in enumerate(qualified,1):
 esc=lambda s:str(s or '未标明').replace('|','/').replace('\n',' ')
 lines.append(f'|{i}|[{x["asin"]}]({x["sourceUrl"]})|{esc(x["evidence"]["selectedColor"])}|{esc(x["materialLabel"])}|{len(x["variants"])}'+('（尺码待核实）' if x['sizeNeedsConfirmation'] else '')+f'|{x["id"]}|')
lines+=['','颜色标签为原站选项原文；卖家标签可能与图片色调不一致，生产以逐款原图确认。完整来源、尺码、成分原文和复核证据见同目录 final-150-manifest.json。']
(R/'最终150款清单.md').write_text('\n'.join(lines)+'\n')
run.update(status='complete',completed_at=now,result=audit);(R/'run.json').write_text(json.dumps(run,ensure_ascii=False,indent=2))
print(json.dumps(audit,ensure_ascii=False))
