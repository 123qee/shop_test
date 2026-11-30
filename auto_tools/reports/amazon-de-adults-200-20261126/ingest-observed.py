"""Ingest public, browser-observed product JSON through the existing collect API."""
import importlib.util
import json
import os
from pathlib import Path
import re
import time

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('adult_collector', ROOT / 'collector-helper.py')
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)
allowed = {c['asin']: c for c in json.loads((ROOT / 'candidate-links.json').read_text())}
seen = {}
inflight = set()
stop = ROOT / 'stop-ingest'

def run(asin, product):
    try:
        collector.process(asin, product)
    finally:
        with collector.LOCK:
            inflight.discard(asin)

print('Watching browser-observed JSON; only current candidate ASINs are accepted.', flush=True)
while not stop.exists():
    for filename in (ROOT / 'devtools-observed').glob('*.json'):
        asin = filename.stem
        if not re.fullmatch(r'[A-Z0-9]{10}', asin) or asin not in allowed:
            continue
        stamp = filename.stat().st_mtime_ns
        if seen.get(asin) == stamp or asin in inflight:
            continue
        try:
            p = json.loads(filename.read_text())
            if p.get('source') != 'amazon' or p.get('sourceProductId') != asin or p.get('sourceUrl') != 'https://www.amazon.de/dp/' + asin:
                raise ValueError('Source mismatch')
            if not p.get('images') or not p.get('variants'):
                raise ValueError('Missing images or variants')
            p['raw'] = {**p.get('raw', {}), 'candidateCategory': allowed[asin]['category'],
                        'candidateGroup': allowed[asin]['group'], 'collectionTask': 'amazon-de-adults-200-20261126'}
            target = ROOT / f'observed-{asin}.json'
            temp = target.with_suffix('.json.tmp')
            temp.write_text(json.dumps(p, ensure_ascii=False, indent=2))
            os.replace(temp, target)
            with collector.LOCK:
                collector.JOBS[asin] = {'state': 'queued', 'title': p['title']}
                inflight.add(asin)
            seen[asin] = stamp
            collector.POOL.submit(run, asin, p)
        except Exception as error:
            print(asin, type(error).__name__, str(error), flush=True)
            seen[asin] = stamp
    time.sleep(0.4)
collector.POOL.shutdown(wait=True)
print('All accepted jobs drained.', flush=True)
