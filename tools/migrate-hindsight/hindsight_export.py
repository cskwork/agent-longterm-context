"""Export all Hindsight banks (documents, mental models, pages) to JSONL files.

Usage: python3 -I hindsight_export.py <out_dir> [api_base]
Read-only against the Hindsight API. Writes <bank>.docs.jsonl, <bank>.mental.jsonl, <bank>.pages.json.
"""

import json
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUT = Path(sys.argv[1])
API = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8888/v1/default"


def get(path, timeout=120):
    with urllib.request.urlopen(API + path, timeout=timeout) as r:
        return json.loads(r.read())


def q(bank):
    return urllib.parse.quote(bank, safe="")


def items(d):
    if isinstance(d, list):
        return d
    for k in ("items", "documents", "mental_models", "results"):
        if isinstance(d.get(k), list):
            return d[k]
    return []


def export_bank(bank):
    ids, off = [], 0
    while True:
        page = items(get(f"/banks/{q(bank)}/documents?limit=200&offset={off}"))
        ids += [x["id"] for x in page]
        if len(page) < 200:
            break
        off += 200
    ids = list(dict.fromkeys(ids))

    def one(doc_id):
        return get(f"/banks/{q(bank)}/documents/{urllib.parse.quote(doc_id, safe='')}")

    with ThreadPoolExecutor(8) as ex, open(OUT / f"{bank.replace(':', '_')}.docs.jsonl", "w") as f:
        for d in ex.map(one, ids):
            f.write(json.dumps(d, ensure_ascii=False) + "\n")

    mental, off = [], 0
    while True:
        page = items(get(f"/banks/{q(bank)}/mental-models?limit=100&offset={off}"))
        mental += page
        if len(page) < 100:
            break
        off += 100
    with open(OUT / f"{bank.replace(':', '_')}.mental.jsonl", "w") as f:
        for m in mental:
            f.write(json.dumps(m, ensure_ascii=False) + "\n")

    try:
        pages = get(f"/banks/{q(bank)}/pages/export", timeout=600)
    except Exception as e:  # pages are optional; report and continue
        pages = {"error": str(e)}
    (OUT / f"{bank.replace(':', '_')}.pages.json").write_text(json.dumps(pages, ensure_ascii=False))
    print(bank, "docs", len(ids), "mental", len(mental), "pages", "error" if "error" in pages else "ok", flush=True)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    banks = [b["bank_id"] for b in get("/banks")["banks"]]
    (OUT / "banks.json").write_text(json.dumps(get("/banks"), ensure_ascii=False, indent=1))
    for b in banks:
        export_bank(b)


if __name__ == "__main__":
    main()
