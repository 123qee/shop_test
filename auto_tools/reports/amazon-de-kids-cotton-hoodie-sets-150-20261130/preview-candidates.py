import json,re,sys,io,concurrent.futures,urllib.request,urllib.parse
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageOps,ImageDraw
ROOT=Path(__file__).resolve().parent;OUT=ROOT/'candidate-preview';OUT.mkdir(exist_ok=True)
rows=json.loads((ROOT/'ui-reviewed.json').read_text());base={r['asin'] for r in json.loads((ROOT/'baseline-amazon.json').read_text())}
selected=[]
for a,r in rows.items():
 t=r['title'].lower()
 if a in base or not re.search(r'set|suit|outfit|2.?piece|2.?teilig|2tlg|zweiteil',t):continue
 if re.search(r'polyester|velour|velvet|shorts|pajama|pyjama|bade|schlaf',t):continue
 if re.search(r'\bmen\b|\bmens\b|herren|\bwomen\b|\bwomens\b|damen',t) and not re.search(r'kid|child|boy|girl|kinder|jungen|m.dchen|teen',t):continue
 if re.search(r'kangaroo|bauchtasch',t) and not re.search(r'zip|rei.verschluss',t):continue
 selected.append(r)
def cache(r):
 f=OUT/(r['asin']+'.jpg');u=r.get('image','')
 if f.exists():return None
 if urllib.parse.urlparse(u).hostname!='m.media-amazon.com':return {'asin':r['asin'],'error':'Unexpected image host'}
 try:Image.open(io.BytesIO(urllib.request.urlopen(u,timeout=15).read(4_000_000))).convert('RGB').save(f)
 except Exception as e:return {'asin':r['asin'],'error':str(e)}
with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:errors=[e for e in pool.map(cache,selected) if e]
for start in range(0,len(selected),30):
 im=Image.new('RGB',(1500,1900),'white');d=ImageDraw.Draw(im)
 for i,r in enumerate(selected[start:start+30]):
  x=i%5*300;y=i//5*310;f=OUT/(r['asin']+'.jpg')
  if f.exists():
   v=ImageOps.contain(Image.open(f).convert('RGB'),(280,250));im.paste(v,(x+(300-v.width)//2,y))
  d.text((x+5,y+252),str(start+i+1)+' '+r['asin'],fill='black')
  for k in range(3):d.text((x+5,y+267+k*12),r['title'][k*43:(k+1)*43],fill='black')
 im.save(OUT/('sheet-'+str(start//30+1)+'.jpg'))
(ROOT/'candidate-plan.json').write_text(json.dumps([dict(r,previewNumber=i+1) for i,r in enumerate(selected)],ensure_ascii=False,indent=2))
(OUT/'errors.json').write_text(json.dumps(errors,ensure_ascii=False,indent=2));print(json.dumps({'sourceCandidates':len(rows),'screenedCandidates':len(selected),'images':len(list(OUT.glob('B*.jpg'))),'errors':errors}))
