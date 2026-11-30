# -*- coding: utf-8 -*-
import json,sys
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parent
allrows=json.loads((ROOT/'review-records.json').read_text());decisions=json.loads((ROOT/'visual-decisions.json').read_text());rows=[r for r in allrows if decisions.get(r['asin'],{}).get('status') not in ['pass','excluded']];index=[]
for page in range((len(rows)+34)//35):
    sheet=Image.new('RGB',(1400,1500),'white');draw=ImageDraw.Draw(sheet)
    for i,r in enumerate(rows[page*35:(page+1)*35]):
        a=r['asin'];im=Image.open(ROOT/'visual-review'/(a+'.jpg'));im.thumbnail((190,258));x=(i%7)*200;y=(i//7)*300;sheet.paste(im,(x+(200-im.width)//2,y))
        draw.text((x+3,y+262),a,fill='black');draw.text((x+3,y+277),str(page*35+i+1),fill='black');index.append({'number':page*35+i+1,'asin':a,'title':r['title'],'color':r['color'],'family':r['family']})
    sheet.save(ROOT/'visual-review'/f'pending-sheet-{page+1}.jpg')
(ROOT/'visual-review'/'pending-index.json').write_text(json.dumps(index,ensure_ascii=False,indent=2));print('Review sheets:',len(index))
