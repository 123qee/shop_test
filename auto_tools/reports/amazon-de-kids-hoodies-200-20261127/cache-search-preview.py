# -*- coding: utf-8 -*-
import json,sys,re,concurrent.futures,urllib.request,urllib.parse,io
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parent;OUT=ROOT/'search-preview';OUT.mkdir(exist_ok=True)
rows=json.loads((ROOT/'candidate-links.json').read_text())+json.loads((ROOT/'additional-search-observations.json').read_text());base={x['asin'] for x in json.loads((ROOT/'baseline-amazon.json').read_text())};seen=set();ims=set();plan=[]
for x in rows:
    a=x['asin'];title=x.get('title','');im=x.get('image','')
    if a in base or a in seen or (ROOT/'observed'/(a+'.json')).exists() or not im or '_CLa' in im:continue
    if re.search(r"\bmen'?s\b|\bwomen'?s\b|softshell|raincoat|windbreaker|puffer|padded|quilt|bathrobe|onesie|jumpsuit|pajama|pyjama|personalisi|personalis",title,re.I):continue
    identity=re.sub(r'_AC_[A-Z0-9,]+_','',urllib.parse.unquote(im))
    if identity in ims:continue
    seen.add(a);ims.add(identity)
    q=urllib.parse.parse_qs(urllib.parse.urlparse(x.get('observedDetailUrl',x['url'])).query);params={k:q[k][0] for k in ['customId','customizationToken','th','psc'] if k in q};x['detailUrl']=x.get('detailUrl')or x['url']+'?'+urllib.parse.urlencode(params or {'th':'1','psc':'1'})
    x['previewPriority']=int(bool(re.search(r'zip|sweat.?jack|reißverschluss|reissverschluss|hooded jacket|kapuzenjack',title,re.I)))*2+int(bool(re.search('print|druck|3d|graphic|dino|unicorn|gaming|spider|stitch|pokemon|sonic|marvel|ninja',title,re.I)))
    plan.append(x)
plan.sort(key=lambda x:-x['previewPriority']);plan=plan[:252]
(ROOT/'search-preview-plan.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2))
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
