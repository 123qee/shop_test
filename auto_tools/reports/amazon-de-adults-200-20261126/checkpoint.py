"""Read-only database audit for this collection task; never writes the database."""
import json
import sqlite3
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[1]
plan = json.loads((OUT / "candidate-plan.json").read_text())
baseline = json.loads((OUT / "baseline-amazon.json").read_text())
old_ids = {r["id"] for r in baseline}
known = {a: group for group in plan["groups"] for a in group["asins"]}
excluded = plan.get("quality_exclusions", {})
db = sqlite3.connect(f"file:{ROOT / 'server/data/app.db'}?mode=ro", uri=True)
rows = db.execute(
    "SELECT id,status,collected,created_at FROM products WHERE created_at >= ? ORDER BY created_at",
    (json.loads((OUT / "run.json").read_text())["started_at"],),
).fetchall()
records = []
for pid, status, raw, created in rows:
    product = json.loads(raw)
    if product.get("source") != "amazon" or pid in old_ids:
        continue
    asin = product.get("sourceProductId")
    group = known.get(asin, {})
    if asin in excluded:
        group = {}
    records.append({
        "id": pid, "status": status, "createdAt": created,
        "category": group.get("category"), "candidateGroup": group.get("key"),
        "selectionEvidence": group.get("evidence"), "collected": product,
        "qualityExclusion": excluded.get(asin),
    })
stamp = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%H%M%S")
scoped = [r for r in records if r["category"]]
snapshot = {"captured_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(), "new_amazon_total": len(records), "new_count": len(scoped), "records": records}
(OUT / f"checkpoint-{stamp}.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2))
(OUT / "checkpoint-current.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2))
summary = [{
    "id": r["id"], "asin": r["collected"].get("sourceProductId"),
    "title": r["collected"].get("title"), "category": r["category"],
    "images": len(r["collected"].get("images", [])),
    "variants": len(r["collected"].get("variants", [])),
} for r in records]
print(json.dumps({"new_count": len(scoped), "categories": dict(Counter(r["category"] for r in scoped)), "latest": summary[-5:]}, ensure_ascii=False))
