# agent-longterm-context

**Long-term memory for AI agents in one SQLite file — no LLM calls to store, no server, zero dependencies.**

It runs as an MCP server (stdio) or CLI on Node 22's built-in `node:sqlite`. Instead of re-reading the whole past, it carries forward a *current understanding state* `C_t = f(C_(t-1), ΔH_t)`. Explicit, atomic state operations update that state: `ADD / UPDATE / CONFIRM / REJECT / LINK / BRANCH / MERGE`. User-confirmed instructions are kept separate from what the agent only inferred. Raw history is kept append-only, so the agent can verify the state against it and search it directly.

[한국어 README](README.ko.md)

## Benchmark: LongMemEval-S pilot

![LongMemEval-S pilot: 84.0% at $0.027 per question vs 94.0% at $0.744 for full history in the prompt](bench/longmemeval/chart.svg)

[LongMemEval](https://github.com/xiaowu0162/LongMemEval) asks questions about a user's history across about 50 past chat sessions (~115k tokens each). We stored every turn as a raw event (**no LLM call to store**). Claude Sonnet 5.5 then answered with `context_recall` as its only tool, choosing its own search queries. The baseline gives the **same model** the whole history in the prompt.

| Same 50 questions, answer model Claude Sonnet 5.5 | **agent-longterm-context** | Full history in prompt |
|---|---|---|
| **Accuracy** | **84.0%** (42/50) | 94.0% (47/50) |
| single-session-user | 100% (6/6) | 100% (6/6) |
| single-session-assistant | 80% (4/5) | 100% (5/5) |
| single-session-preference | 100% (3/3) | 100% (3/3) |
| knowledge-update | **100%** (7/7) | 100% (7/7) |
| temporal-reasoning | 84.6% (11/13) | 92.3% (12/13) |
| multi-session | 58.3% (7/12) | 91.7% (11/12) |
| abstention (unanswerable) | **100%** (4/4) | 75% (3/4) |
| Median input tokens per question | **30k** | 168k |
| Mean answer cost per question (list price) | **$0.027** | $0.744 |
| Median latency | 8.0 s (4 turns) | 5.2 s (1 turn) |
| LLM calls to store ~50 sessions | **0** (median 168 ms) | 0 |

**What this shows.** Recall-only memory keeps 89% of full-context accuracy with 18% of the input tokens at 1/27 of the cost. It needs no extraction model, no embeddings, and no database server. Full context keeps working only while the whole history fits in the window, and it costs this much on every question.

**With a smaller model (Claude Haiku 5.5, same 50 questions, same Sonnet judge):**

| | agent-longterm-context | Full history in prompt |
|---|---|---|
| Accuracy | 68.0% (34/50) | 92.0% (46/50) |
| multi-session | 33.3% (4/12) | 83.3% (10/12) |
| single-session-preference | 33.3% (1/3) | 100% (3/3) |
| knowledge-update / abstention | 100% / 100% | 100% / 100% |
| Mean answer cost per question | **/usr/bin/bash.0018** | /usr/bin/bash.254 |

Recall-only memory depends on how well the answering model searches. Haiku issued fewer and narrower queries and gave up sooner. On 2 of 3 preference questions it asked the user instead of searching. Full context barely cared about the model (94 → 92). Memory did (84 → 68). Also note that Haiku with full history (92%, /usr/bin/bash.25) beats Sonnet with recall (84%, /usr/bin/bash.027). While the whole history fits in the context window, full context is a strong baseline. The case for this project is cost and histories that do **not** fit, which LongMemEval-M will test.

**Where it loses.** The gap is almost all in multi-session aggregation ("how many … in total"). In half of the misses, the agent found the right message, but the ~140-character snippet cut off the answer. Letting the agent expand a hit is the next fix (see the roadmap).

**Honest caveats**
- This is a **50-question stratified pilot** (seed 1), not the full 500. With n=50, one question moves the score by 2 points.
- The judge is Claude Sonnet 5.5 with the **official LongMemEval judge prompts**. The paper used GPT-4o as judge.
- In the Sonnet alc run, two questions crashed the runner on their first attempt, and both were rerun after the fix. One is now scored right and one wrong. When the agent runs out of turns without answering, the runner scores the question **wrong**; it is never dropped.
- Other systems publish higher numbers, e.g. Hindsight 91.4% in its paper (arXiv 2512.12818) and 94.6% on its site. Those were measured with **different answer and judge models**, so they are **not directly comparable** to the table above. A same-model comparison is on the roadmap.
- This run measures raw-history recall only. The state operations (the core idea of this project) are not used yet.

Reproduce, read the judge prompts, or check every answer: [bench/longmemeval/](bench/longmemeval/).

---

## Quick install

Requires **Node.js 22.13+**. No npm packages (`npm install` is not needed).

### Let your agent do it

Tell your coding agent:

```
Clone https://github.com/kimseungdae/agent-longterm-context and install it by following AGENTS.md. Use the bank name my-project.
```

The agent-facing steps are in [AGENTS.md](AGENTS.md): numbered commands, how to verify each one, and the rules for using the tools.

### Install it yourself

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # last line should say all checks passed
npm test                         # optional

# register with Claude Code (this project only)
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

[docs/clients.md](docs/clients.md) covers other clients (Codex, Cursor), scopes, and a SessionStart hook that injects the state automatically.

You can also use it from the CLI only:

```sh
node bin/alc.mjs apply --bank my-project --event-role user --event-text "Let's use SQLite for the DB" \
  --ops '[{"op":"ADD","kind":"decision","subject":"storage","body":"Use SQLite","certainty":"confirmed"}]'
node bin/alc.mjs state  --bank my-project --budget 1500
node bin/alc.mjs recall --bank my-project "sqlite"
```

---

## The problem

- Retrieving and re-reading memories for every question (plain RAG) means the context is rebuilt at read time. The latest correction, a conflict, or a condition can drop out of the results.
- As memory grows, reading a full index or summary every time overflows the context again.
- Summaries don't record what they dropped, so a lost detail leaves nothing to find it again.
- When the agent's **inferred intent** and the user's **explicitly confirmed instructions** sit in the same memory, a wrong guess hardens into "fact" (state pollution).

Research question: **with the same model and the same context budget, can experience improve judgment quality?** Saving tokens is a side effect.

## Concepts

### 1. Current understanding state and state operations

The state is updated incrementally when something is written. At read time, the current state comes first. An item is one of `constraint / goal / decision / preference / fact / intent / question`. It holds conditions, criteria, and open issues, not just conclusions.

| Operation | v0.1 behaviour |
|---|---|
| `ADD` | New item |
| `UPDATE` | Creates a new version and marks the old one `superseded`; the lineage is kept |
| `CONFIRM` | Turns an `inferred` item into a `confirmed` one |
| `REJECT` | Rejects an item or abandons a branch. A reason is required. Nothing is deleted |
| `LINK` | Relation between items (`causes` `depends_on` `supports` `contradicts` `related`) |
| `BRANCH` / `MERGE` | Explore an alternative on a branch, then merge it into main. The merge is refused as a conflict if main changed after the branch was made |

All operations in one call are applied **atomically**: if one fails, all are rolled back. Every operation is logged. From that log you can rebuild the state at any past time (`STATE at`) and the difference between two times (`DIFF`). See [docs/context-state-engine.md](docs/context-state-engine.md) and [docs/implementation.md](docs/implementation.md).

### 2. Confirmed vs inferred

Every item carries a `certainty` (`confirmed` | `inferred`), and there is no default. The state output shows the two in separate sections. Inferred items are marked "not confirmed by the user; do not treat as fact".

### 3. Raw history and direct search

Raw events are append-only: triggers forbid updating or deleting them. `context_recall` runs one lexical search over state items (past versions included), probes, and raw events. Each result comes back with its source id. The search handles Korean particles as well as English. It is not semantic (embedding) search.

### 4. Failure-first index (probes)

A question the state could not answer, or answered wrongly, is stored as a probe. The probe is linked to the item or event that actually held the answer. When a similar question comes later, search points there. In small experiments this beat "predicted importance", but it was **worse than direct lexical search over raw events**. That is why v0.1 always offers direct search as well. See [docs/failure-first-index.md](docs/failure-first-index.md).

### 5. Level of detail and token budget

Only the resolution that is needed gets loaded: item summary → change history → raw text. Output is filled in priority order within a token budget, and whatever did not fit is reported as "N omitted". **Token counts are character-based estimates** (about 4 ASCII characters or 1 Hangul syllable per token). They can differ a lot from a real tokenizer. See [docs/associative-memory.md](docs/associative-memory.md).

## Tools (MCP and CLI)

| Tool | Query operator | What it does |
|---|---|---|
| `context_state` | STATE | Current (or `at` a past time) understanding state, within a token budget |
| `context_apply` | — | Applies several state operations atomically and links the triggering `event` as their source |
| `context_log` | — | Records a raw event only |
| `context_recall` | FIND | Lexical search over items, probes, and raw events, with time range, sources, and budget |
| `context_history` | PREV / NEXT | All versions of an item, with its operations, reasons, relations, and sources |
| `context_probe` | — | Registers an unanswered question and links where the answer was |
| `context_diff` | DIFF | State difference between two times |

`CAUSE / EFFECT / ASSOC` are limited to stored relations shown one hop deep. Input formats are in [AGENTS.md](AGENTS.md) §3, and behaviour details are in [docs/implementation.md](docs/implementation.md).

---

## Compared with plain RAG and Hindsight

[Hindsight](https://github.com/vectorize-io/hindsight) is an open-source (MIT) agent memory system. The Hindsight column below summarizes its public docs; this repository has not verified it. The agent-longterm-context column describes **v0.1**.

| Aspect | Plain RAG | Hindsight (public docs) | agent-longterm-context v0.1 |
|---|---|---|---|
| When work happens | At read time | LLM extraction at write time (retain), plus search at read time (recall) | At write time, the agent applies explicit state operations. At read time, the current state comes first and raw history is searched as a backup |
| What is stored | Document chunks | Facts, time, entities, relations, observations, mental models | State items (kind, subject, body, certainty) plus raw events |
| LLM calls to store | Embedding calls | LLM extraction for every retained message batch | **None.** Writing raw events is plain SQLite inserts |
| History | Overwrite or append | Observations keep evidence and change history | Version lineage, operation log, and raw events; past states can be rebuilt |
| Inferred vs confirmed | No distinction | Not found in the public summary | `certainty` is required; switched with `CONFIRM` / `REJECT` |
| Search | Semantic | Semantic + BM25 + graph + temporal, rank fusion, cross-encoder rerank | Lexical only (FTS5 trigram + LIKE), time range |
| Runtime | Vector DB | PostgreSQL + pgvector, MCP endpoint | One SQLite file per bank, MCP stdio, zero dependencies |

The two can be combined. Hindsight could serve as the storage and search layer, with the state-operation layer and probes added on top. Nobody has tried that yet.

## Status

| | |
|---|---|
| Implemented (v0.1) | SQLite store (events, items, operations, relations, branches, probes). Atomic application of all 7 state operations. Confirmed/inferred split. Past state and diff. Korean and English lexical search. Approximate token budget. MCP stdio server (no SDK). CLI. Install doctor |
| Verified | 40 tests (operation semantics, atomicity, search, budget truncation, probes, MCP round-trip, invalid input). A LongMemEval-S pilot (above) |
| Not yet verified | Whether the state operations improve judgment over raw-history search on real long-term conversations. The benchmark above only stores raw history and does not use state operations yet |
| Left out of v0.1 | Semantic search, automatic extraction, multi-hop CAUSE/EFFECT, an operator DSL, nested branches, a raw-event retention policy ([details](docs/implementation.md#9-v01-에서-뺀-것)) |

## Roadmap

1. **Full LongMemEval-S (500 questions)**, with per-type scores and the same answer model across all systems.
2. **Fix what the pilot exposed.** Hits are shown as about 140-character snippets, and half of the pilot's misses were "the answer was cut off". Planned: a way to expand a hit to its full turn or session.
3. **State operations on the benchmark**: measure state + raw search against raw search alone, especially on knowledge-update and temporal questions.
4. **More baselines** at the same answer model and memory budget: plain RAG, Hindsight.
5. Feature candidates, added only if evaluation shows they are needed: a semantic search path, multi-hop relations, point-in-time indexes.

All results are published as measured, including failures and unfavourable numbers.

## Docs

The design docs are in Korean.

- [AGENTS.md](AGENTS.md) — install steps and tool rules for agents
- [bench/longmemeval/](bench/longmemeval/) — benchmark runner, judge prompts, raw results
- [docs/clients.md](docs/clients.md) — Claude Code, Codex, and Cursor setup; SessionStart hook
- [docs/implementation.md](docs/implementation.md) — v0.1 spec (data model, operation semantics, search, budget, MCP)
- [docs/context-state-engine.md](docs/context-state-engine.md) — context state engine design
- [docs/failure-first-index.md](docs/failure-first-index.md) — failure-first index
- [docs/associative-memory.md](docs/associative-memory.md) — associative memory, LOD, query operators
- [docs/experiments.md](docs/experiments.md) — earlier synthetic experiments and their limits
- [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) — Claude Code skill (optional)

## License

MIT — [LICENSE](LICENSE). Copyright (c) 2026 kimseungdae
