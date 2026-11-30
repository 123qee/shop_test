# -*- coding: utf-8 -*-
import json,sys
from pathlib import Path
sys.path.insert(0,'/tmp/amazon-adult-image-review-deps')
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parent
rows=json.loads((ROOT/'review-records.json').read_text());index={}
for category in ['adult-short','kids-short']:
    selected=[r for r in rows if r['category']==category];prefix=category.split('-')[0]
    index[prefix]=[{'number':i+1,'asin':r['asin'],'title':r['collected']['title']} for i,r in enumerate(selected)]
    for page in range((len(selected)+34)//35):
        sheet=Image.new('RGB',(1400,1350),'white');draw=ImageDraw.Draw(sheet)
        for i,row in enumerate(selected[page*35:(page+1)*35]):
            a=row['asin'];im=Image.open(ROOT/'visual-review'/(a+'.jpg'));im.thumbnail((190,228))
            x=(i%7)*200;y=(i//7)*270;sheet.paste(im,(x+(200-im.width)//2,y))
            draw.text((x+3,y+231),a,fill='black');draw.text((x+3,y+247),str(page*35+i+1)+' '+prefix,fill='black')
        sheet.save(ROOT/'visual-review'/f'{prefix}-sheet-{page+1}.jpg')
(ROOT/'visual-review'/'sheet-index.json').write_text(json.dumps(index,ensure_ascii=False,indent=2))
print(json.dumps({k:len(v) for k,v in index.items()}))
