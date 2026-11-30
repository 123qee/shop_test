"""Read source product images and build labelled sheets for internal visual QA."""
import sys
sys.path.insert(0, '/tmp/amazon-adult-image-review-deps')
from PIL import Image, ImageDraw
from pathlib import Path
import json, urllib.request, urllib.parse, concurrent.futures, io
ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'visual-review'; OUT.mkdir(exist_ok=True)
records = ([{'collected': p, 'category': 'adult-crew-sweatshirt'} for p in json.loads((ROOT/'supplement-observed.json').read_text())] if '--supplements' in sys.argv else json.loads((ROOT/'checkpoint-current.json').read_text())['records'])
def fetch(row):
    p=row['collected']; a=p['sourceProductId']; dest=OUT/(a+'.jpg')
    if dest.exists(): return (a,None)
    u=p['images'][0]
    if 'wsrv.nl' in u: u=urllib.parse.parse_qs(urllib.parse.urlparse(u).query)['url'][0]
    try:
        data=urllib.request.urlopen(u, timeout=15).read(8_000_000)
        im=Image.open(io.BytesIO(data)); im.convert('RGB').save(dest)
        return (a,None)
    except Exception as e: return (a,str(e))
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    results=list(pool.map(fetch,records))
errors=[{'asin':a,'error':e} for a,e in results if e]
(OUT/'image-errors.json').write_text(json.dumps(errors,ensure_ascii=False,indent=2))
for page in range((len(records)+34)//35):
    sheet=Image.new('RGB',(1400,1350),'white'); draw=ImageDraw.Draw(sheet)
    for i,row in enumerate(records[page*35:(page+1)*35]):
        p=row['collected'];a=p['sourceProductId'];x=(i%7)*200;y=(i//7)*270;f=OUT/(a+'.jpg')
        if f.exists():
            im=Image.open(f);im.thumbnail((190,228));sheet.paste(im,(x+(200-im.width)//2,y))
        draw.text((x+4,y+232),a,fill='black')
        draw.text((x+4,y+247),str(page*35+i+1)+' '+row['category'].replace('adult-',''),fill='black')
    sheet.save(OUT/(('supplement-' if '--supplements' in sys.argv else 'sheet-')+str(page+1)+'.jpg'))
print(json.dumps({'records':len(records),'images':len(records)-len(errors),'errors':errors,'sheets':(len(records)+34)//35}))
