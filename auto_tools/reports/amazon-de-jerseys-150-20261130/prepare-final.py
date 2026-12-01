import json,re,collections,urllib.parse
from pathlib import Path
ROOT=Path(__file__).resolve().parent
j=json.loads((ROOT/'ui-reviewed.json').read_text());ids=json.loads((ROOT/'ui-ingest-results.json').read_text())
order=json.loads((ROOT/'visual-review/review-order.json').read_text())
# Decisions made by examining all 175 primary images. Similar styles are excluded conservatively.
excluded={19:'休闲球迷Polo，保守排除，保留比赛/训练球衣',32:'Polo款，保守排除，保留比赛/训练球衣',35:'德国绿色1990款与58相近，仅计58',55:'德国主场图案与28相近，仅计28',70:'门兴黑色第三球衣与72相近，仅计72',83:'美式橄榄球82同版型换色，仅计82',84:'美式橄榄球82同版型换色，仅计82',87:'素色包边棒球服与85相近，仅计85',92:'素色包边棒球服与85相近，仅计85',94:'定制包边棒球服与90相近，仅计90',98:'纽约99条纹图案与88重复，仅计88',101:'Brooklyn42图案与93重复，仅计93',107:'定制竖条纹棒球服与99相近，仅计99',109:'Cleveland99图案与91重复，仅计91',111:'定制包边棒球服与90相近，仅计90',112:'定制包边棒球服与90相近，仅计90',117:'JAKO Team同系列不同人群/换色，仅计1',118:'hummel Core XK同系列不同人群/换色，仅计6',119:'Entrada26同系列不同人群/换色，仅计27',122:'Squadra25同系列不同人群/换色，仅计2',123:'德国同赛季白色球衣与67图案相近，仅计67',125:'素色Nike Park相近款，保守仅计132',126:'hummel Core XK同系列不同人群/换色，仅计6',130:'Erima Madrid同系列不同人群/换色，仅计77',159:'素色训练备选，保守不计入本次150款'}
assert len(ids)==175 and len(excluded)==25
def norm(x):return re.sub(r'[^a-z0-9]+','',str(x).lower())
def group(r,p):
 t=r['title'].lower();kid=bool(re.search(r'children|child|kids|\bboys?\b|\bgirls?\b|\bbaby\b|\bjr\b|jungen',t));men=bool(re.search(r"\bmen\b|\bmens\b|herren",t));women=bool(re.search(r'\bwomen\b|\bwomens\b|damen|ladies',t))
 if kid and not (men or women or re.search(r'\badults?\b',t)):return 'kids-short'
 if kid:return 'short'
 if men and not women:return 'men-short'
 if women and not men:return 'women-short'
 return 'short'
def sport(r):
 t=r['title'].lower()
 if 'spalding' in t or 'shooting' in t:return 'basketball'
 if 'baseball' in t:return 'baseball'
 if 'american football' in t or 'polk high' in t:return 'american-football'
 if 'rugby' in t or 'all blacks' in t or 'canterbury' in t:return 'rugby'
 if 'kempa' in t or 'handball' in t or 'dhb' in t or 'füchse' in t:return 'handball'
 return 'football-and-team-training'
plan=[];issues=[];retained_skus={}
for o in order:
 a=o['asin'];r=j[a];p=json.loads((ROOT/'observed'/(a+'.json')).read_text());n=o['n'];decision='excluded' if n in excluded else 'qualified'
 assert r['collection']=='submitted' and r.get('composition')
 assert not re.search(r'cotton|baumwoll|cotone|algod',r['composition'],re.I)
 assert (ROOT/'visual-review'/(a+'.jpg')).exists()
 vv=p.get('variants',[]);current=next((v for v in vv if v.get('sourceSkuId')==a),None)
 scope={k:v for k,v in (current or {}).get('options',{}).items() if k.lower()!='size'}
 if not scope and r.get('color'):scope={'Color':r['color']}
 selected=[v for v in vv if all(norm(v.get('options',{}).get(k,''))==norm(value) for k,value in scope.items())]
 selected=[v for v in selected if not re.search(r'long|lang|sleeveless|pack[^\d]*[2-9]|[2-9][^a-z]*pack',str(v.get('options',{}).get('Size','')),re.I)]
 recovered=False
 if not selected:
  if not r.get('size'):issues.append({'asin':a,'reason':'No observed size or matching source variation'})
  else:
   opt={'Size':r['size']}
   if r.get('color'):opt['Color']=r['color']
   selected=[{'sourceSkuId':a,'options':opt,'price':p['price']['value']}];recovered=True
 selected=[dict(v) for v in selected]
 # A single fallback source variation can retain its known public selected size.
 if len(selected)==1 and not selected[0].get('options',{}).get('Size') and r.get('size'):
  selected[0]['options']=dict(selected[0].get('options',{}),Size=r['size']);recovered=True
 size_review=any(not v.get('options',{}).get('Size') or re.search(r'unit size|one size|einheits',v.get('options',{}).get('Size',''),re.I) for v in selected)
 if decision=='qualified':
  for v in selected:
   k=v.get('sourceSkuId')
   if k in retained_skus:issues.append({'asin':a,'overlapWith':retained_skus[k],'sku':k})
   retained_skus[k]=a
 plan.append({'number':n,'asin':a,'id':ids[a]['id'],'title':r['title'],'status':decision,'reason':excluded.get(n,'主图复核为短袖球服，来源成分明确不含棉'),'composition':r['composition'],'sport':sport(r),'groupId':group(r,p),'material':'polyester','scope':scope,'variants':selected,'originalVariantCount':len(vv),'retainedVariantCount':len(selected),'sizeRecoveredFromPublicSelection':recovered,'sizeNeedsConfirmation':size_review,'image':r.get('image'),'sourceUrl':r['url'],'evidence':{'facts':r.get('facts',''),'description':r.get('description',''),'details':r.get('details',''),'selectedColor':r.get('color'),'selectedSize':r.get('size')}})
qualified=[x for x in plan if x['status']=='qualified'];assert len(qualified)==150
(ROOT/'final-review-plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2))
print(json.dumps({'qualified':len(qualified),'excluded':len(excluded),'sports':dict(collections.Counter(x['sport'] for x in qualified)),'groups':dict(collections.Counter(x['groupId'] for x in qualified)),'sizesNeedConfirmation':sum(x['sizeNeedsConfirmation'] for x in qualified),'sourceSizeRecovery':sum(x['sizeRecoveredFromPublicSelection'] for x in qualified),'variantCounts':sum(x['retainedVariantCount'] for x in qualified),'issues':issues},ensure_ascii=False,indent=2))
