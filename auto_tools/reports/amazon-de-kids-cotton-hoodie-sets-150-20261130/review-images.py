import json,sys,io,urllib.request,urllib.parse,concurrent.futures,hashlib
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageOps,ImageDraw
ROOT=Path(__file__).resolve().parent
OUT=ROOT/'visual-review';OUT.mkdir(exist_ok=True)
reviews=json.loads((ROOT/'ui-reviewed.json').read_text())
ids=json.loads((ROOT/'ui-ingest-results.json').read_text())
rows=[reviews[a] for a in ids]
def cache(r):
    a=r['asin'];f=OUT/(a+'.jpg')
    if f.exists():return None
    u=r.get('image')
    if not u:
        p=json.loads((ROOT/'observed'/(a+'.json')).read_text());u=p['images'][0]
        if urllib.parse.urlparse(u).hostname=='wsrv.nl':u=urllib.parse.parse_qs(urllib.parse.urlparse(u).query).get('url',[''])[0]
    if urllib.parse.urlparse(u).hostname!='m.media-amazon.com':return {'asin':a,'error':'Unexpected image host'}
    try:
        data=urllib.request.urlopen(u,timeout=20).read(8_000_000)
        im=Image.open(io.BytesIO(data));im.convert('RGB').save(f)
    except Exception as e:return {'asin':a,'error':str(e)}
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:errors=[x for x in pool.map(cache,rows) if x]
for start in range(0,len(rows),30):
    sheet=Image.new('RGB',(1500,1900),'white');d=ImageDraw.Draw(sheet)
    for i,r in enumerate(rows[start:start+30]):
        x=(i%5)*300;y=(i//5)*310;f=OUT/(r['asin']+'.jpg')
        if f.exists():
            im=ImageOps.contain(Image.open(f).convert('RGB'),(280,255));sheet.paste(im,(x+(300-im.width)//2,y))
        d.text((x+8,y+258),str(start+i+1)+' '+r['asin'],fill='black')
        t=r['title']
        for k in range(2):d.text((x+8,y+274+k*13),t[k*44:(k+1)*44],fill='black')
    sheet.save(OUT/('sheet-'+str(start//30+1)+'.jpg'))
(OUT/'image-errors.json').write_text(json.dumps(errors,indent=2))
(OUT/'review-order.json').write_text(json.dumps([{'n':i+1,'asin':r['asin'],'title':r['title']} for i,r in enumerate(rows)],ensure_ascii=False,indent=2))
print(json.dumps({'rows':len(rows),'cached':len(list(OUT.glob('B*.jpg'))),'errors':errors}))
