# -*- coding: utf-8 -*-
"""Reuse the existing local form to persist browser-observed review evidence.
Only the project extension collects products. This bridge reads the database.
"""
import importlib.util,json,os,re,secrets,sqlite3,urllib.parse
from pathlib import Path
from http.server import ThreadingHTTPServer
ROOT=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('existing_collector_form',ROOT.parent/'amazon-de-adults-200-20261126/collector-helper.py')
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
base.ROOT=ROOT;base.PORT=8798;base.JOBS={}
RUN=json.loads((ROOT/'run.json').read_text())
DB=ROOT.parents[1]/'server/data/app.db'
def read_reviews():
    f=ROOT/'ui-reviewed.json'
    return json.loads(f.read_text()) if f.exists() else {}
def atomic(name,obj):
    f=ROOT/name;t=f.with_suffix(f.suffix+'.tmp');t.write_text(json.dumps(obj,ensure_ascii=False,indent=2));os.replace(t,f)
def sync():
    reviews=read_reviews();wanted={a:r for a,r in reviews.items() if r.get('collection')=='submitted'};found={}
    if wanted:
        db=sqlite3.connect('file:'+str(DB)+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
        for row in db.execute('SELECT id,created_at,collected FROM products WHERE created_at>=?',(RUN['started_at'],)):
            p=json.loads(row['collected']);a=p.get('sourceProductId')
            if p.get('source')!='amazon' or a not in wanted:continue
            destination=ROOT/'observed'/(a+'.json')
            if not destination.exists():
                destination.write_text(json.dumps(p,ensure_ascii=False,indent=2))
            found[a]={'state':'saved','id':row['id'],'createdAt':row['created_at']}
        db.close()
    atomic('ui-ingest-results.json',found)
    return {'counts':{'reviewed':len(reviews),'submitted':len(wanted),'saved':len(found),'pending':len(set(wanted)-set(found))},'pending':sorted(set(wanted)-set(found))}
class Handler(base.Handler):
    def send(self,status,body,content_type='application/json; charset=utf-8'):
        if content_type.startswith('text/html'):
            body=body.replace('成人款采集辅助页','童装连帽套装复核记录').replace('Amazon.de 成人款采集入库','Amazon.de 童装连帽卫衣套装复核').replace('仅将已核验的公开商品详情保存到项目母库。','保存公开商品的材质与款式复核证据，并核对项目插件的入库结果。').replace('入库核验商品','保存复核记录')
        return super().send(status,body,content_type)
    def do_GET(self):
        if self.path=='/status':return self.send(200,json.dumps(sync(),ensure_ascii=False))
        return super().do_GET()
    def do_POST(self):
        try:
            if self.path!='/enqueue':return self.send(404,'{}')
            if self.headers.get('Origin')!='http://127.0.0.1:8798':return self.send(403,'Unexpected origin')
            n=int(self.headers.get('Content-Length','0'))
            if not 0<n<10_000_000:return self.send(400,'Invalid request length')
            fields=urllib.parse.parse_qs(self.rfile.read(n).decode())
            if not secrets.compare_digest(fields.get('csrf',[''])[0],base.TOKEN):return self.send(403,'Invalid form token')
            rows=json.loads(fields['products'][0]);assert isinstance(rows,list) and 0<len(rows)<=500
            reviews=read_reviews()
            for r in rows:
                a=r.get('asin','');assert re.fullmatch('[A-Z0-9]{10}',a) and r.get('title') and r.get('collection') in ['submitted','skipped']
                if reviews.get(a,{}).get('collection')=='submitted' and r['collection']=='skipped':continue
                reviews[a]=r
            atomic('ui-reviewed.json',reviews);result=sync();result['accepted']=len(rows)
            return self.send(200,json.dumps(result,ensure_ascii=False))
        except Exception as e:return self.send(400,str(e))
if __name__=='__main__':
    print('Local kids hoodie set review form: http://127.0.0.1:8798/',flush=True)
    ThreadingHTTPServer(('127.0.0.1',8798),Handler).serve_forever()
