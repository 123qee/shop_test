# -*- coding: utf-8 -*-
"""Cache observed Amazon primary images for visual review; no database writes."""
import json,time,concurrent.futures,urllib.request,urllib.parse,io,sys,os
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image
ROOT=Path(__file__).resolve().parent
OUT=ROOT/'visual-review';OUT.mkdir(exist_ok=True)
seen=set();jobs=[];errors=[]
def cache(f):
    p=json.loads(f.read_text());a=p['sourceProductId'];out=OUT/(a+'.jpg')
    if out.exists():return None
    u=p['images'][0]
    if urllib.parse.urlparse(u).hostname!='m.media-amazon.com':return {'asin':a,'error':'Unexpected source image host'}
    try:
        data=urllib.request.urlopen(u,timeout=15).read(8_000_000)
        im=Image.open(io.BytesIO(data));im.convert('RGB').save(out)
        return None
    except Exception as e:return {'asin':a,'error':str(e)}
print('Caching observed Amazon images for review.',flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    while not (ROOT/'stop-image-cache').exists():
        for f in (ROOT/'observed').glob('*.json'):
            if f.name not in seen:seen.add(f.name);jobs.append(pool.submit(cache,f))
        time.sleep(.5)
    for job in jobs:
        r=job.result()
        if r:errors.append(r)
(OUT/'image-errors.json').write_text(json.dumps(errors,ensure_ascii=False,indent=2))
print(json.dumps({'observed':len(seen),'cached':len(list(OUT.glob('B*.jpg'))),'errors':errors}),flush=True)
