# -*- coding: utf-8 -*-
import json,sys,re,concurrent.futures,urllib.request,urllib.parse,io
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parent;OUT=ROOT/'last-preview';OUT.mkdir(exist_ok=True)
rows=json.loads((ROOT/'last-search-observations.json').read_text());old={x['asin'] for x in json.loads((ROOT/'baseline-amazon.json').read_text())};seen=set();plan=[]
for r in rows:
 a=r['asin']
 if a in old or a in seen or (ROOT/'observed'/(a+'.json')).exists():continue
 seen.add(a);r['detailUrl']=r['url']+'?th=1&psc=1';plan.append(r)
(ROOT/'last-preview-plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2))
def fetch(x):
    a=x['asin'];f=OUT/(a+'.jpg')
    if f.exists():return None
    try:
        if urllib.parse.urlparse(x['image']).hostname!='m.media-amazon.com':raise ValueError('Unexpected image host')
        data=urllib.request.urlopen(x['image'],timeout=15).read(6_000_000);Image.open(io.BytesIO(data)).convert('RGB').save(f)
    except Exception as e:return {'asin':a,'error':str(e)}
with concurrent.futures.ThreadPoolExecutor(max_workers=8)as pool:errors=[e for e in pool.map(fetch,plan)if e]
(OUT/'errors.json').write_text(json.dumps(errors,indent=2))
for page in range((len(plan)+34)//35):
    sheet=Image.new('RGB',(1400,1500),'white');draw=ImageDraw.Draw(sheet)
    for i,x in enumerate(plan[page*35:(page+1)*35]):
        a=x['asin'];f=OUT/(a+'.jpg');xx=(i%7)*200;y=(i//7)*300
        if f.exists():
            im=Image.open(f);im.thumbnail((190,258));sheet.paste(im,(xx+(200-im.width)//2,y))
        draw.text((xx+3,y+263),a,fill='black');draw.text((xx+3,y+279),str(page*35+i+1),fill='black')
    sheet.save(OUT/f'sheet-{page+1}.jpg')
print(json.dumps({'previewCandidates':len(plan),'images':len(plan)-len(errors),'sheets':(len(plan)+34)//35,'errors':errors}),flush=True)
