# -*- coding: utf-8 -*-
"""Import only the reviewed 100+100 products via existing tracked collection APIs."""
import json,sqlite3,urllib.request,threading,concurrent.futures,sys,os
from pathlib import Path
from datetime import datetime,timezone
ROOT=Path(__file__).resolve().parent
rows=json.loads((ROOT/'selected-200-source-records.json').read_text())
baseline={r['asin'] for r in json.loads((ROOT/'baseline-amazon.json').read_text())}
assert len(rows)==200 and len({r['asin'] for r in rows})==200
assert all(sum(r['category']==c for r in rows)==100 for c in ['adult-short','kids-short'])
assert all(r['asin'] not in baseline and (ROOT/'visual-review'/(r['asin']+'.jpg')).exists() for r in rows)
results=json.loads((ROOT/'ingest-results.json').read_text()) if (ROOT/'ingest-results.json').exists() else {}
db=sqlite3.connect(f'file:{ROOT.parents[1]/"server/data/app.db"}?mode=ro',uri=True)
existing={r[0] for r in db.execute("select json_extract(collected,'$.sourceProductId') from products where json_extract(collected,'$.source')='amazon'")}
conflicts={r['asin'] for r in rows if r['asin'] in existing and results.get(r['asin'],{}).get('state')!='saved'}
assert not conflicts,('Newly collected elsewhere; replace from reserves before importing',sorted(conflicts))
print(json.dumps({'validated':200,'adult':100,'kids':100,'productsWithVideo':sum(bool(r['collected'].get('videos')) for r in rows),'dryRun':'--dry-run' in sys.argv}),flush=True)
if '--dry-run' in sys.argv:sys.exit(0)
def api(path,payload=None):
    data=json.dumps(payload).encode() if payload is not None else None
    req=urllib.request.Request('http://localhost:8787/api'+path,data,{'Content-Type':'application/json'},method='POST' if data is not None else 'GET')
    with urllib.request.urlopen(req,timeout=180) as res:return json.load(res)
bf=ROOT/'batches.json';batches=json.loads(bf.read_text()) if bf.exists() else {}
for category in ['adult-short','kids-short']:
    if category not in batches:
        urls=[r['collected']['raw']['observedDetailUrl'] for r in rows if r['category']==category]
        batches[category]=api('/collect/batches',{'source':'amazon','urls':urls})['id']
        bf.write_text(json.dumps(batches,indent=2))
lock=threading.Lock()
def process(r):
    a=r['asin']
    if results.get(a,{}).get('state')=='saved':return
    try:
        p=r['collected'];p['raw']['collectionReview']={'task':'amazon-de-shortsleeves-200-20261127','status':'qualified','audience':'adult' if r['category']=='adult-short' else 'kids','category':r['category'],'reviewedAt':datetime.now(timezone.utc).isoformat(),'evidence':'Source size/fit options and actual primary-image short-sleeve crewneck structure were reviewed'}
        res=api('/collect',{'product':p,'batch':{'id':batches[r['category']],'url':p['raw']['observedDetailUrl']}})
        out={'state':'saved' if not res.get('duplicate') else 'duplicate','id':res['id'],'category':r['category'],'result':res}
    except Exception as e:out={'state':'failed','category':r['category'],'error':str(e)}
    with lock:
        results[a]=out;tmp=ROOT/'ingest-results.tmp';tmp.write_text(json.dumps(results,ensure_ascii=False,indent=2));os.replace(tmp,ROOT/'ingest-results.json')
        if len(results)%20==0:print(json.dumps({'completed':len(results),'saved':sum(x['state']=='saved' for x in results.values()),'failed':sum(x['state']=='failed' for x in results.values()),'duplicate':sum(x['state']=='duplicate' for x in results.values())}),flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:list(pool.map(process,rows))
details={c:api('/collect/batches/'+bid) for c,bid in batches.items()}
(ROOT/'batch-results.json').write_text(json.dumps(details,ensure_ascii=False,indent=2))
print(json.dumps({'saved':sum(x['state']=='saved' for x in results.values()),'errors':{a:x for a,x in results.items() if x['state']!='saved'},'batches':{c:{k:v for k,v in d.items() if k!='items'} for c,d in details.items()}},ensure_ascii=False),flush=True)
