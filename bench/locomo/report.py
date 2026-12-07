"""Report for bench/locomo/run.mjs results: accuracy with session-cluster bootstrap 95% CIs, first vs later turns,
attachment kinds, input tokens, cost, and paired exact McNemar tests (Holm-corrected) on the same questions.

Usage: python3 bench/locomo/report.py results.jsonl [--markdown]
Keeps the last row per (cond, sim, turn), as run.mjs documents.
"""
import json
import random
import sys
from collections import defaultdict
from itertools import combinations
from math import comb

rows = {}
for line in open(sys.argv[1]):
    if line.strip():
        r = json.loads(line)
        rows[(r["cond"], r["sim"], r["turn"])] = r
md = "--markdown" in sys.argv
ORDER = ["none", "hindsight", "every", "later2k", "later8k", "later8kr"]
conds = [c for c in ORDER if any(k[0] == c for k in rows)] + sorted({k[0] for k in rows} - set(ORDER))
# only questions answered in every condition
keys = sorted({(s, t) for (_, s, t) in rows})
keys = [k for k in keys if all((c, *k) in rows for c in conds)]
sims = sorted({s for s, _ in keys})


def acc(c, ks):
    return sum(rows[(c, *k)]["correct"] for k in ks) / len(ks) if ks else float("nan")


def boot(c, ks, n=2000, seed=1):
    by = defaultdict(list)
    for k in ks:
        by[k[0]].append(k)
    groups = list(by.values())
    rnd = random.Random(seed)
    vals = []
    for _ in range(n):
        pick = [k for g in (rnd.choice(groups) for _ in groups) for k in g]
        vals.append(acc(c, pick))
    vals.sort()
    return vals[int(0.025 * n)], vals[int(0.975 * n) - 1]


def mcnemar(a, b, ks):
    x = sum(1 for k in ks if rows[(a, *k)]["correct"] and not rows[(b, *k)]["correct"])
    y = sum(1 for k in ks if rows[(b, *k)]["correct"] and not rows[(a, *k)]["correct"])
    n = x + y
    p = min(1.0, 2 * sum(comb(n, j) for j in range(min(x, y) + 1)) / 2 ** n) if n else 1.0
    return x, y, p


def med(v):
    v = sorted(v)
    return v[len(v) // 2] if v else 0


first = [k for k in keys if k[1] == 0]
later = [k for k in keys if k[1] > 0]
print(f"{len(sims)} sessions, {len(keys)} questions per condition ({len(first)} first, {len(later)} later)\n")
print("| Condition | All [95% CI] | First | Later [95% CI] | Median input tokens (later) | Cost |")
print("|---|---|---|---|---|---|")
for c in conds:
    lo, hi = boot(c, keys)
    llo, lhi = boot(c, later)
    cost = sum((rows[(c, *k)].get("answer_cost_usd") or 0) + (rows[(c, *k)].get("judge_cost_usd") or 0) for k in keys)
    print(f"| {c} | {100*acc(c, keys):.1f}% [{100*lo:.1f}, {100*hi:.1f}] | {100*acc(c, first):.1f}% | {100*acc(c, later):.1f}% [{100*llo:.1f}, {100*lhi:.1f}] | "
          f"{med([rows[(c, *k)]['input_tokens'] for k in later]):,} | ${cost:.2f} |")

print("\nLater turns by what the hook attached:\n")
print("| Condition | Attached | n | Accuracy | Same questions under every | Model searched |")
print("|---|---|---|---|---|---|")
for c in conds:
    kinds = defaultdict(list)
    for k in later:
        kinds[rows[(c, *k)]["attached"]].append(k)
    for kind, ks in sorted(kinds.items()):
        ev = f"{100*acc('every', ks):.1f}%" if "every" in conds else "-"
        searched = sum(1 for k in ks if (rows[(c, *k)].get("answer_turns") or 1) > 1)
        print(f"| {c} | {kind} | {len(ks)} | {100*acc(c, ks):.1f}% | {ev} | {searched} |")

for label, ks in (("all questions", keys), ("later turns", later)):
    pairs = list(combinations(conds, 2))
    tests = [(a, b, *mcnemar(a, b, ks)) for a, b in pairs]
    # Holm correction
    order = sorted(range(len(tests)), key=lambda i: tests[i][4])
    adj = [0.0] * len(tests)
    run = 0.0
    for rank, i in enumerate(order):
        run = max(run, min(1.0, (len(tests) - rank) * tests[i][4]))
        adj[i] = run
    print(f"\nPaired McNemar, {label} (A only right / B only right, exact p, Holm-adjusted p):\n")
    print("| A | B | A only | B only | p | p (Holm) |")
    print("|---|---|---|---|---|---|")
    for i, (a, b, x, y, p) in enumerate(tests):
        print(f"| {a} | {b} | {x} | {y} | {p:.4f} | {adj[i]:.4f} |")

cats = sorted({rows[(conds[0], *k)]["category"] for k in keys})
print("\nBy LoCoMo category (1 multi-hop, 2 temporal, 3 open-domain, 4 single-hop):\n")
print("| Category | n | " + " | ".join(conds) + " |")
print("|---|---|" + "---|" * len(conds))
for cat in cats:
    ks = [k for k in keys if rows[(conds[0], *k)]["category"] == cat]
    print(f"| {cat} | {len(ks)} | " + " | ".join(f"{100*acc(c, ks):.1f}%" for c in conds) + " |")
