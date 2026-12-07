"""Held-out memory eval: Hindsight recall vs ALC auto-recall on the same migrated history.

Usage: python3 -I eval_memory.py <export_dir> <out_dir> [n_questions]
1. Sample sessions from the Hindsight export (fixed seed) and let Sonnet write one question + gold answer each.
2. Build the memory context per condition: Hindsight recall (H4, H8 tokens) and ALC auto-recall (A2, A4, A8 budget).
3. Haiku answers from the context only; Sonnet grades each answer against the gold answer, blind to the condition.
Claude runs use a clean cwd outside the ALC folder map, no user settings, no MCP, and ALC_AUTO_RECALL=off.
"""

import json
import os
import random
import re
import subprocess
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

EXPORT, OUT = Path(sys.argv[1]), Path(sys.argv[2])
N = int(sys.argv[3]) if len(sys.argv) > 3 else 40
ALC = str(Path(__file__).resolve().parents[2] / "bin/alc.mjs")
HS = "http://127.0.0.1:8888/v1/default/banks/agents/memories/recall"
CLEAN = Path("/tmp/alc-eval-clean")
CONDITIONS = {"H4": ("hs", 4096), "H8": ("hs", 8192), "A2": ("alc", 2000), "A4": ("alc", 4000), "A8": ("alc", 8000)}


def claude(model, prompt, system):
    env = {**os.environ, "ALC_AUTO_RECALL": "off"}
    cmd = ["claude", "-p", "--model", model, "--setting-sources", "project", "--strict-mcp-config",
           "--no-session-persistence", "--tools", "", "--system-prompt", system, "--output-format", "json"]
    err = ""
    for _ in range(3):
        r = subprocess.run(cmd, input=prompt, capture_output=True, text=True, cwd=CLEAN, env=env, timeout=300)
        try:
            return json.loads(r.stdout)["result"]
        except Exception:
            err = (r.stderr or r.stdout)[:300]
    raise RuntimeError(f"claude failed: {err}")


def sample_docs():
    docs = []
    for line in open(EXPORT / "agents.docs.jsonl"):
        d = json.loads(line)
        t = d.get("original_text") or ""
        if d["id"].startswith("survey-baseline:") or not (3000 <= len(t) <= 400000):
            continue
        kind = "conversation" if d["id"].startswith("conversation:") else "hermes" if t.lstrip().startswith("[{") else "note"
        docs.append((kind, d))
    rnd = random.Random(20261207)
    picks = rnd.sample([d for k, d in docs if k == "conversation"], int(N * 0.7))
    picks += rnd.sample([d for k, d in docs if k == "hermes"], min(int(N * 0.15), sum(k == "hermes" for k, _ in docs)))
    picks += rnd.sample([d for k, d in docs if k == "note"], N - len(picks))
    return picks


def doc_text(d):
    t = d.get("original_text") or ""
    lines = []
    for l in t.split("\n") if not t.lstrip().startswith("[{") else []:
        try:
            r = json.loads(l)
        except Exception:
            continue
        if r.get("role") in ("user", "assistant"):
            lines.append(f"{r['role']}: {r.get('content', '')}")
    if t.lstrip().startswith("[{"):
        lines = [f"{m.get('role')}: {m.get('content', '')}" for m in json.loads(t)]
    body = "\n".join(lines) if lines else t
    return body[:40000]


GEN_SYS = ("You write evaluation questions for a long-term memory system of a software developer's AI agents. "
           "Reply with JSON only.")
GEN_PROMPT = """Below is one past session (or note) from the memory. Write ONE question that the same user might ask an agent
weeks later, whose answer is a specific fact stated in this text: a decided value, a chosen option and its reason, a file or
command, a result or number. Rules:
- The question must make sense without seeing this text, and name enough context (project/topic) to be findable.
- Do not quote long unique strings, ids, or hashes in the question.
- The answer must be short (one sentence) and fully supported by the text.
- Use the main language of the text (Korean or English).
- If the text has no such specific fact, return {{"skip": true}}.
Return: {{"question": "...", "answer": "...", "skip": false}}

TEXT:
{text}"""

ANS_SYS = ("You answer a user's question using only the MEMORY block of past sessions. Give the single best answer in one "
           "or two sentences. If the memory does not contain the answer, reply exactly: 기록 없음")
JUDGE_SYS = "You grade answers. Reply with JSON only."
JUDGE_PROMPT = """Question: {q}
Gold answer: {gold}
Candidate answer: {cand}
Is the candidate answer correct, i.e. does it state the key fact of the gold answer without contradicting it?
"기록 없음" (no record) is incorrect. Return {{"correct": true}} or {{"correct": false}}."""


def parse_json(s):
    m = re.search(r"\{.*\}", s, re.S)
    return json.loads(m.group(0)) if m else {}


def gen(d):
    try:
        r = parse_json(claude("sonnet", GEN_PROMPT.format(text=doc_text(d)), GEN_SYS))
    except Exception as e:
        return None
    if r.get("skip") or not r.get("question"):
        return None
    return {"doc": d["id"], "created_at": d.get("created_at"), "question": r["question"], "gold": r["answer"]}


def hs_context(q, tokens):
    req = urllib.request.Request(HS, data=json.dumps({"query": q, "max_tokens": tokens}).encode(),
                                 headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        res = json.loads(r.read()).get("results") or []
    return "\n".join(f"- [{(x.get('mentioned_at') or x.get('occurred_start') or '')[:10]}] {x.get('text', '')}" for x in res)


def alc_context(q, budget):
    r = subprocess.run(["node", ALC, "auto-recall", "--bank", "agents", "--budget", str(budget), "--prompt", q],
                       capture_output=True, text=True, timeout=60, env={**os.environ, "ALC_AUTO_RECALL": "on"})
    return r.stdout


def run_one(item):
    out = {}
    for c, (kind, b) in CONDITIONS.items():
        ctx = hs_context(item["question"], b) if kind == "hs" else alc_context(item["question"], b)
        ans = claude("haiku", f"MEMORY:\n{ctx}\n\nQUESTION: {item['question']}", ANS_SYS).strip()
        verdict = parse_json(claude("sonnet", JUDGE_PROMPT.format(q=item["question"], gold=item["gold"], cand=ans), JUDGE_SYS))
        out[c] = {"ctx_chars": len(ctx), "answer": ans, "correct": bool(verdict.get("correct"))}
    return {**item, "results": out}


def mcnemar(a, b):
    from math import comb
    n01 = sum(1 for x, y in zip(a, b) if x and not y)
    n10 = sum(1 for x, y in zip(a, b) if y and not x)
    n = n01 + n10
    p = min(1.0, 2 * sum(comb(n, k) for k in range(0, min(n01, n10) + 1)) / 2 ** n) if n else 1.0
    return n01, n10, p


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    CLEAN.mkdir(parents=True, exist_ok=True)
    qfile = OUT / "questions.jsonl"
    if not qfile.exists():
        with ThreadPoolExecutor(8) as ex:
            qs = [q for q in ex.map(gen, sample_docs()) if q]
        qfile.write_text("".join(json.dumps(q, ensure_ascii=False) + "\n" for q in qs))
    qs = [json.loads(l) for l in qfile.read_text().splitlines() if l.strip()]
    print("questions", len(qs), flush=True)
    with ThreadPoolExecutor(8) as ex:
        rows = list(ex.map(run_one, qs))
    (OUT / "results.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    summary = {}
    for c in CONDITIONS:
        ok = [r["results"][c]["correct"] for r in rows]
        chars = sorted(r["results"][c]["ctx_chars"] for r in rows)
        summary[c] = {"correct": sum(ok), "n": len(ok), "acc": round(100 * sum(ok) / len(ok), 1), "median_ctx_chars": chars[len(chars) // 2]}
    for a, b in [("A4", "H4"), ("A8", "H8"), ("A8", "H4"), ("A2", "H4"), ("A4", "A8")]:
        summary[f"{a}_vs_{b}"] = dict(zip(("only_a", "only_b", "p"), mcnemar([r["results"][a]["correct"] for r in rows], [r["results"][b]["correct"] for r in rows])))
    (OUT / "summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
