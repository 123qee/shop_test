"""Local UI bridge: accepts observed public product data, uses existing collect API.

No Amazon HTTP access, browser automation, or direct database writes occur here.
"""
import concurrent.futures
import html
import json
import queue
import re
import secrets
import subprocess
import os
import threading
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = 8796
TOKEN = secrets.token_urlsafe(32)
LOCK = threading.Lock()
JOBS = json.loads((ROOT / 'bridge-jobs.json').read_text()) if (ROOT / 'bridge-jobs.json').exists() else {}
POOL = concurrent.futures.ThreadPoolExecutor(max_workers=8)
BASELINE = {x['asin'] for x in json.loads((ROOT / 'baseline-amazon.json').read_text())}
EXTRACTOR = ('async () => {' + (ROOT / 'readonly-extractor.js').read_text()
    + ';const product=await AmazonReadOnly.amazonExtractor.extractDetail();'
    + 'if(product){product.raw={...product.raw,observedProductFacts:document.querySelector("#productFactsDesktopExpander")?.innerText,'
    + 'observedAt:new Date().toISOString()};}return product;}')

CLIENT = """const form=document.querySelector('form'),input=document.querySelector('#products'),out=document.querySelector('#result'),button=form.querySelector('button');
async function refresh(){try{const r=await fetch('/status');if(!r.ok)throw Error(await r.text());const s=await r.json();document.querySelector('#status').textContent=JSON.stringify(s,null,2);}catch(e){out.textContent=e.message;}}
form.addEventListener('submit',async e=>{e.preventDefault();try{JSON.parse(input.value);}catch{input.setCustomValidity('Please enter a JSON array.');input.reportValidity();return;}button.disabled=true;try{const r=await fetch(form.action,{method:'POST',body:new URLSearchParams(new FormData(form))});const t=await r.text();if(!r.ok)throw Error(t);out.textContent=t;input.value='';await refresh();}catch(e){out.textContent=e.message;}finally{button.disabled=false;}});
input.addEventListener('input',()=>input.setCustomValidity(''));
document.querySelector('#refresh').addEventListener('click',refresh);refresh();setInterval(refresh,4000);
"""

def process(asin, product):
    try:
        payload = json.dumps({'product': product}).encode()
        request = urllib.request.Request('http://localhost:8787/api/collect', payload, {'Content-Type': 'application/json'}, method='POST')
        with urllib.request.urlopen(request, timeout=240) as response:
            result = json.load(response)
        repaired = False
        if result.get('duplicate') and any('_CLa' in u for u in product.get('images', [])):
            server = ROOT.parents[1] / 'server'
            command = ['/Users/didi/.nvm/versions/node/v18.20.8/bin/node', str(server / 'node_modules/tsx/dist/cli.mjs'),
                       str(ROOT / 'repair-source-images.ts'), str(ROOT / f'observed-{asin}.json')]
            proc = subprocess.run(command, cwd=server, env={**os.environ, 'DB_PATH': str(server / 'data/app.db')}, capture_output=True, text=True, timeout=30)
            if proc.returncode:
                raise RuntimeError(proc.stderr[-500:])
            repair = json.loads(proc.stdout.strip().splitlines()[-1])
            repaired = repair.get('repaired', False)
        with LOCK:
            JOBS[asin].update(state='repaired' if repaired else 'duplicate' if result.get('duplicate') else 'saved', result=result)
    except Exception as error:
        with LOCK:
            JOBS[asin].update(state='failed', error=str(error))
    with LOCK:
        (ROOT / 'bridge-jobs.json').write_text(json.dumps(JOBS, ensure_ascii=False, indent=2))

class Handler(BaseHTTPRequestHandler):
    def send(self, status, body, content_type='application/json; charset=utf-8'):
        data = body.encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/client.js':
            return self.send(200, CLIENT, 'text/javascript; charset=utf-8')
        if self.path == '/status':
            with LOCK:
                counts = {key: sum(j['state'] == key for j in JOBS.values()) for key in ['queued', 'saved', 'repaired', 'duplicate', 'failed', 'needs-image-repair']}
                details = [{'asin': a, **j} for a, j in JOBS.items()]
            candidates = json.loads((ROOT / 'candidate-links.json').read_text())
            pending = [c for c in candidates if c['asin'] not in JOBS or JOBS[c['asin']]['state'] in ['failed', 'needs-image-repair']]
            return self.send(200, json.dumps({'counts': counts, 'jobs': details, 'pending': pending}, ensure_ascii=False))
        if self.path != '/':
            return self.send(404, '{}')
        body = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>成人款采集辅助页</title>
<h1>Amazon.de 成人款采集入库</h1><p>仅将已核验的公开商品详情保存到项目母库。</p>
<form action="/enqueue" method="post"><input type="hidden" name="csrf" value="{TOKEN}">
<label for="products">详情数据 JSON（必填）</label><br><textarea id="products" name="products" rows="12" cols="100" required spellcheck="false" autocapitalize="none"></textarea><br>
<button type="submit">入库核验商品</button></form><p id="result" role="status"></p>
<button type="button" id="refresh">刷新结果</button><pre id="status" aria-live="polite"></pre>
<details><summary>只读提取器</summary><label for="extractor">只读DOM提取器</label><textarea id="extractor" readonly rows="5" cols="100">{html.escape(EXTRACTOR)}</textarea></details>
<script src="/client.js" defer></script></html>'''
        self.send(200, body, 'text/html; charset=utf-8')

    def do_POST(self):
        if self.path != '/enqueue':
            return self.send(404, '{}')
        try:
            if self.headers.get('Origin') != f'http://127.0.0.1:{PORT}':
                return self.send(403, 'Unexpected origin')
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length < 5_000_000:
                return self.send(400, 'Invalid request length')
            fields = urllib.parse.parse_qs(self.rfile.read(length).decode())
            if not secrets.compare_digest(fields.get('csrf', [''])[0], TOKEN):
                return self.send(403, 'Invalid form token')
            products = json.loads(fields['products'][0])
            if not isinstance(products, list) or not 0 < len(products) <= 25:
                return self.send(400, 'Supply 1 to 25 observed products')
            accepted, skipped = [], []
            for product in products:
                asin = product.get('sourceProductId', '')
                if (not re.fullmatch(r'[A-Z0-9]{10}', asin) or product.get('source') != 'amazon'
                    or product.get('sourceUrl') != 'https://www.amazon.de/dp/' + asin
                    or not product.get('title') or not product.get('images') or not product.get('variants')):
                    raise ValueError('Invalid or incomplete Amazon product')
                with LOCK:
                    if asin in BASELINE or (asin in JOBS and JOBS[asin]['state'] not in ['failed', 'needs-image-repair']):
                        skipped.append(asin)
                        continue
                    (ROOT / f'observed-{asin}.json').write_text(json.dumps(product, ensure_ascii=False, indent=2))
                    JOBS[asin] = {'state': 'queued', 'title': product['title'], 'queuedAt': datetime.now(timezone.utc).isoformat()}
                    accepted.append(asin)
                POOL.submit(process, asin, product)
            return self.send(202, json.dumps({'accepted': accepted, 'skipped': skipped}, ensure_ascii=False))
        except Exception as error:
            return self.send(400, str(error))

    def log_message(self, *_):
        pass

if __name__ == '__main__':
    print(f'Collector UI: http://127.0.0.1:{PORT}/', flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
