"""Judge whether recalled past context was needed for a real prompt (rows from session_recall_extract.mjs).

Labels: needed (a specific past fact the reply depends on), helpful (relevant background, reply is fine without it),
irrelevant (unrelated or only shares words). The judge sees the last 4 turns before the prompt, not the full session.
Usage: python3 judge_session_recall.py rows.jsonl out.jsonl [later_sample=120] [min_fresh_weight]
With min_fresh_weight, only later prompts whose fresh part matches at least that strongly are sampled, and first prompts are skipped.
"""
import json
import os
import random
import re
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROWS, OUT = Path(sys.argv[1]), Path(sys.argv[2])
N = int(sys.argv[3]) if len(sys.argv) > 3 else 120
MIN_W = float(sys.argv[4]) if len(sys.argv) > 4 else None
CLEAN = Path("/tmp/alc-eval-clean")

SYS = "You judge whether retrieved memory is needed for a reply. Output only JSON."
PROMPT = """A user is working with a coding/assistant agent. Before the agent replies to the NEW MESSAGE, a memory system retrieved PAST CONTEXT from earlier, different sessions.

RECENT CONVERSATION (last turns before the message, may be cut):
{prev}

NEW MESSAGE:
{prompt}

PAST CONTEXT (retrieved from other sessions):
{recall}

Label the PAST CONTEXT for this message:
- "needed": it contains a specific fact (decision, value, path, prior result, preference, constraint) that the agent must know to reply correctly, and the recent conversation does not already give it.
- "helpful": it is relevant background that would make the reply better, but the agent can reply correctly without it.
- "irrelevant": it is unrelated, or only shares words with the message.
Return {{"label": "needed"|"helpful"|"irrelevant", "why": "<one short sentence>"}}"""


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


def judge(row):
    text = PROMPT.format(prev=row["prev"][-2400:] or "(none)", prompt=row["prompt"], recall=row["recall"][:15000])
    try:
        m = re.search(r"\{.*\}", claude("sonnet", text, SYS), re.S)
        v = json.loads(m.group(0)) if m else {}
    except Exception as e:  # keep the row, mark the failure
        v = {"label": "error", "why": str(e)[:200]}
    return {k: row[k] for k in ("conv", "k", "kind", "weight")} | {"fresh_weight": row.get("fresh_weight"), "fresh_chars": row.get("fresh_chars"), "prompt": row["prompt"][:300]} | v


def main():
    CLEAN.mkdir(exist_ok=True)
    rows = [json.loads(l) for l in ROWS.read_text().splitlines() if l.strip()]
    first = [r for r in rows if r["kind"] == "first" and r["recall"]]
    later = [r for r in rows if r["kind"] == "later" and r["recall"]]
    if MIN_W is not None:
        first = []
        later = [r for r in later if r.get("fresh_weight", 0) >= MIN_W]
    random.Random(7).shuffle(later)
    sample = first + later[:N]
    with ThreadPoolExecutor(8) as ex:
        res = list(ex.map(judge, sample))
    OUT.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in res))
    for kind in ("first", "later"):
        c = Counter(r["label"] for r in res if r["kind"] == kind)
        print(kind, sum(c.values()), dict(c))
    for lo, hi in ((0, 10), (10, 1e9)):
        c = Counter(r["label"] for r in res if r["kind"] == "later" and lo <= r["weight"] < hi)
        print(f"later weight [{lo},{hi})", dict(c))


main()
