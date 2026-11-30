# -*- coding: utf-8 -*-
"""Import reviewed products only, incrementally, through the existing collection API."""
import json,threading,concurrent.futures,urllib.request,os,fcntl,sqlite3
from pathlib import Path
from datetime import datetime,timezone
ROOT=Path(__file__).resolve().parent
lockfile=open(ROOT/'import.lock','w');fcntl.flock(lockfile,fcntl.LOCK_EX|fcntl.LOCK_NB)
read=lambda n:json.loads((ROOT/n).read_text())
decisions=read('visual-decisions.json');rows=read('review-records.json');baseline={r['asin'] for r in read('baseline-amazon.json')}
results=read('ingest-results.json') if (ROOT/'ingest-results.json').exists() else {}
approved=[r for r in rows if decisions.get(r['asin'],{}).get('status')=='pass' and r['asin'] not in results]
remaining=200-sum(v['state']=='saved' and decisions.get(a,{}).get('status')=='pass' for a,v in results.items());approved=approved[:max(0,remaining)]
assert all(r['asin'] not in baseline for r in approved)
def api(path,payload=None):
    data=json.dumps(payload).encode() if payload is not None else None
    req=urllib.request.Request('http://localhost:8787/api'+path,data,{'Content-Type':'application/json'},method='POST' if data is not None else 'GET')
    with urllib.request.urlopen(req,timeout=180) as resp:return json.load(resp)
if not approved:print('No new reviewed products to import.',flush=True);raise SystemExit(0)
urls=[r['collected']['raw']['observedDetailUrl'] for r in approved]
bid=api('/collect/batches',{'source':'amazon','urls':urls})['id']
batches=read('batches.json') if (ROOT/'batches.json').exists() else []
batches.append({'id':bid,'asins':[r['asin'] for r in approved],'total':len(approved)})
(ROOT/'batches.json').write_text(json.dumps(batches,indent=2))
(ROOT/('approved-'+bid+'.json')).write_text(json.dumps(approved,ensure_ascii=False,indent=2))
print(json.dumps({'importing':len(approved),'previouslySaved':200-remaining,'batchId':bid}),flush=True)
lock=threading.Lock()
def one(r):
    a=r['asin'];p=r['collected'];d=decisions[a];category=d['category']
    try:
        p['raw'].update(candidateCategory=category,collectionReview={'task':'amazon-de-kids-hoodies-200-20261127','status':'qualified','category':category,'hood':True,'zipper':category=='kids-zip-hoodie-with-pockets','pockets':category=='kids-zip-hoodie-with-pockets','evidence':d['evidence'],'reviewedAt':datetime.now(timezone.utc).isoformat()})
        res=api('/collect',{'product':p,'batch':{'id':bid,'url':p['raw']['observedDetailUrl']}})
        result={'state':'duplicate' if res.get('duplicate') else 'saved','id':res['id'],'batchId':bid,'category':category}
    except Exception as e:result={'state':'failed','error':str(e),'batchId':bid}
    with lock:
        results[a]=result;tmp=ROOT/'ingest-results.tmp';tmp.write_text(json.dumps(results,ensure_ascii=False,indent=2));os.replace(tmp,ROOT/'ingest-results.json')
        saved=sum(x['state']=='saved' for x in results.values())
        (ROOT/'progress.json').write_text(json.dumps({'target':200,'saved':saved,'qualifiedSaved':sum(x['state']=='saved' and decisions.get(a,{}).get('status')=='pass' for a,x in results.items()),'approvedForThisBatch':len(approved),'batchId':bid,'state':'in-progress'},indent=2))
        if len(results)%10==0:print(json.dumps({'saved':saved,'processed':len(results),'failed':sum(x['state']=='failed' for x in results.values()),'duplicate':sum(x['state']=='duplicate' for x in results.values())}),flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:list(pool.map(one,approved))
detail=api('/collect/batches/'+bid);(ROOT/('batch-'+bid+'.json')).write_text(json.dumps(detail,ensure_ascii=False,indent=2))
print(json.dumps({'saved':sum(x['state']=='saved' for x in results.values()),'batch':{k:v for k,v in detail.items() if k!='items'}}),flush=True)
