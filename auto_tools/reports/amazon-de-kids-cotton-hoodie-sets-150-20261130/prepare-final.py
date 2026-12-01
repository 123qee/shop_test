import json,re,sqlite3,collections,urllib.parse
from pathlib import Path
R=Path(__file__).resolve().parent
read=lambda f:json.loads((R/f).read_text())
j,ids,order=read('ui-reviewed.json'),read('ui-ingest-results.json'),read('visual-review/review-order.json')
ex=read('draft-exclusions.json')
reasons={}
for ns,reason in [([5,6,7,8,9,15,16,20,30,79,83,96,97,99,102,107,111,114,177],'套头连帽上衣有口袋，不符合原款无上衣口袋规则'),([10],'裤装为满版斑点图案，不符合纯色底布局部印花要求'),([11,19,22,44,45],'现有主图未能确认正面无上衣口袋，保守排除'),([14,18],'存在明显对比色侧片或袖部细节，保守排除'),([21],'所选款为贴布装饰，非本次局部印花结构'),([74,94,98,105],'所选原款没有可确认的局部印花'),([78,85,86,87,89,93,110,112],'满版图案或渐变背景，不符合纯色底布局部印花要求'),([146],'拼图主图中的所选黑色LA款与第124条同图同色重复'),([214],'仅单件连帽卫衣，未确认配套长裤，不计套装')]:
 for n in ns:reasons[n]=reason
for o in order:
 if o['n'] in reasons:ex[o['asin']]=reasons[o['n']]
assert not any('待逐项' in v for v in ex.values())
assert len(ex)==68
norm=lambda x:re.sub(r'[^a-z0-9]+','',str(x).lower())
def asset(u):
 u=urllib.parse.unquote(u or ''); m=re.search(r'/images/I/([^./]+)',u);return m.group(1) if m else u
plan=[];issues=[];sku_owner={};assets={}
for o in order:
 a=o['asin'];q=j[a];p=read('observed/'+a+'.json');status='excluded' if a in ex else 'qualified';comp=q.get('composition','')
 assert comp and (R/'visual-review'/(a+'.jpg')).exists()
 vv=p.get('variants',[]);cur=next((v for v in vv if v.get('sourceSkuId')==a),None)
 scope={k:v for k,v in (cur or {}).get('options',{}).items() if k.lower()!='size'}
 if not scope and q.get('color'):scope={'Color':q['color']}
 variants=[dict(v) for v in vv if all(norm(v.get('options',{}).get(k,''))==norm(val) for k,val in scope.items())]
 recovered=False
 if not variants:
  v=dict(cur or {'sourceSkuId':a,'options':{}});v['options']=dict(v.get('options',{}));v['options'].update(scope)
  if q.get('size'):v['options']['Size']=q['size'];recovered=True
  if not cur and p.get('price'):v['price']=p['price']['value']
  variants=[v]
 if len(variants)==1 and not variants[0].get('options',{}).get('Size') and q.get('size'):
  variants[0]['options']=dict(variants[0].get('options',{}),Size=q['size']);recovered=True
 size_pending=any(not v.get('options',{}).get('Size') or re.search(r'unit size|one size|einheits',str(v.get('options',{}).get('Size','')),re.I) for v in variants)
 cotton_perc=re.findall(r'(\d+(?:[.,]\d+)?)\s*%\s*(?:(?:pure|reine)\s+)?(?:cotton|baumwolle)',comp,re.I)
 pending=not cotton_perc or bool(re.search(r'titan|cototn',comp,re.I))
 if status=='qualified':
  assert cotton_perc or re.search(r'cotton|baumwolle|cototn',comp,re.I)
  assert not cotton_perc or min(float(x.replace(',','.')) for x in cotton_perc)>50
  for v in variants:
   k=v['sourceSkuId']
   if k in sku_owner:issues.append({'asin':a,'other':sku_owner[k],'sku':k})
   sku_owner[k]=a
  key=asset((p.get('images')or[''])[0])
  if key in assets:issues.append({'asin':a,'imageDuplicate':assets[key]})
  assets[key]=a
 plan.append({'number':o['n'],'id':ids[a]['id'],'asin':a,'status':status,'reason':ex.get(a,'原图复核：童装连帽上衣＋长裤，纯色底布局部印花，上衣套头无口袋' if o['n']!=17 else '原图复核：童装印花连帽拉链上衣＋长裤，拉链款口袋符合规则'),'title':q['title'],'composition':comp,'materialNeedsConfirmation':pending,'materialLabel':comp+('；棉含量待核实'+('（原站成分拼写或翻译异常）' if re.search(r'titan|cototn',comp,re.I) else '') if pending else ''),'material':'unknown' if pending else ('cotton' if all(float(x.replace(',','.'))==100 for x in cotton_perc) else 'blend'),'topZipper':o['n']==17,'topPockets':o['n']==17,'scope':scope,'variants':variants,'originalVariantCount':len(vv),'retainedVariantCount':len(variants),'sizeRecoveredFromPublicSelection':recovered,'sizeNeedsConfirmation':size_pending,'sourceUrl':q['url'],'image':(p.get('images')or[''])[0],'imageAsset':asset((p.get('images')or[''])[0]),'evidence':{'facts':q.get('facts',''),'description':q.get('description',''),'details':q.get('details',''),'selectedColor':q.get('color'),'selectedSize':q.get('size')}})
qf=[x for x in plan if x['status']=='qualified'];assert len(qf)==150
baseline_ids={x['id'] for x in read('baseline-amazon.json')};db=sqlite3.connect('file:'+str(R.parent.parent/'server/data/app.db')+'?mode=ro',uri=True)
baseline_skus=set()
for pid,c in db.execute('select id,collected from products'):
 if pid in baseline_ids:
  p=json.loads(c);baseline_skus.update(v.get('sourceSkuId') for v in p.get('variants',[]));baseline_skus.add(p.get('sourceProductId'))
overlaps=sorted(set(sku_owner)&baseline_skus)
assert not issues and not overlaps,(issues,overlaps)
(R/'final-review-plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2))
result={'qualified':len(qf),'excluded':len(ex),'materialNeedsConfirmation':sum(x['materialNeedsConfirmation'] for x in qf),'sizeNeedsConfirmation':sum(x['sizeNeedsConfirmation'] for x in qf),'retainedVariants':sum(len(x['variants']) for x in qf),'baselineSkuOverlaps':overlaps,'duplicateIssues':issues}
(R/'preflight-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2));print(json.dumps(result,ensure_ascii=False))
