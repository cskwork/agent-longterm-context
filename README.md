# agent-longterm-context (ALC)

[![M8ven Score](https://m8ven.ai/badge/mcp/kimseungdae-agent-longterm-context-qyyzav?v=3a8955784970ffeba63295a3dd45cb81)](https://m8ven.ai/mcp/kimseungdae-agent-longterm-context-qyyzav?s=readme) [![Glama MCP server](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context/badge)](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context)

**Long-term memory for AI agents in one SQLite file. No LLM calls to store, no embeddings, no server, zero dependencies.**

On [LongMemEval-S](https://github.com/xiaowu0162/LongMemEval) (all 500 questions, v0.9.7, rerun on 2026-12-17) Claude Haiku 5.5 answered **90.6–91.4%** correctly in three runs with a 16k-token memory ledger, while reading **5× fewer input tokens** than the same model given the whole history (92.6% and 92.4%, two runs). Storing the history took **no LLM call**. These numbers attach the full ledger; the Claude Code hook delivers less (see [where it is weaker](#where-it-is-weaker-measured)).

It runs as an MCP server (stdio) or a CLI on Node 22's built-in `node:sqlite`. Raw history is stored append-only and searched lexically. On top of it sits a *current understanding state* that explicit, atomic operations update (`ADD / UPDATE / CONFIRM / REJECT / LINK / BRANCH / MERGE`), with user-confirmed instructions kept apart from what the agent only inferred.

[한국어 README](README.ko.md) · [Changelog](CHANGELOG.md)

Listed on [Glama](https://glama.ai/mcp/servers/kimseungdae/agent-longterm-context): see the tool list and quality score there, and try the server online with the MCP Inspector. To run it in Docker: `docker build -t alc . && docker run -i --rm -v alc-data:/data alc` (stdio, bank `default`, data in the `alc-data` volume).

## What it feels like

Your agent forgets everything between sessions. With ALC, what you told it
weeks ago is still there — in one SQLite file on your machine, with no LLM
call and no embedding when it was stored.

> **Three weeks ago:** "For this project, always run the tests before committing.
> And I prefer short commit messages."
>
> **Today, new session:** "Commit this fix."
>
> The agent recalls both instructions before acting — and keeps what you
> *confirmed* apart from what it only *inferred*, so a guess never silently
> becomes a rule.

*(Illustrative example of the recall flow, not a captured session.)*

## Quick install

Requires **Node.js 22.13+**. No npm packages (`npm install` is not needed).

Tell your coding agent:

```
Clone https://github.com/kimseungdae/agent-longterm-context and install it by following AGENTS.md. Use the bank name my-project.
```

Or install it yourself:

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # last line: 모두 통과 (all checks passed)
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

Recommended coding setup, the auto-recall hook, and other clients: [Quick install details](#quick-install-details).

## Highlights (v0.9.7, measured 2026-12-17)

Every number below was measured on 2026-12-17 with v0.9.7, on all 500 LongMemEval-S questions unless stated, with Claude Haiku 5.5 answering and Claude Sonnet 5.5 judging with the official LongMemEval prompts. Each link opens the result file, which holds the question, the gold answer, the model's answer and the verdict for every question.

| What was measured | Result | Files |
|---|---|---|
| 16k-token ledger attached to the question | **91.4%, 90.6%, 90.8%** (three runs), median 32.6k input tokens | [r1](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r2-haiku-5-5.jsonl) · [r3](bench/longmemeval/results/v0.9.7/s500-ledger16k-guide-r3-haiku-5-5.jsonl) |
| 8k-token ledger (the default `recall.budget`) | **90.6%, 90.0%, 89.2%** (three runs), median 22.3k input tokens | [r1](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r2-haiku-5-5.jsonl) · [r3](bench/longmemeval/results/v0.9.7/s500-ledger8k-guide-r3-haiku-5-5.jsonl) |
| Whole history in the prompt, same model, rules and judge | 92.6%, 92.4% (two runs), median **168.5k** input tokens | [r1](bench/longmemeval/results/v0.9.7/s500-full-guide-r1-haiku-5-5.jsonl) · [r2](bench/longmemeval/results/v0.9.7/s500-full-guide-r2-haiku-5-5.jsonl) |
| GPT (`gpt-6.2-sol`, Codex CLI) with the 16k / 8k ledger, same Sonnet judge | **91.4%, 91.0%** / 91.2%, 91.2% (two runs each; the second has 499 answers) | [details](#same-measurements-with-gpt-codex-cli) |
| Sonnet 5.5 with the 16k ledger, 100-question stratified sample | **97.0%** (97/100) | [file](bench/longmemeval/results/v0.9.7/s100-ledger16k-guide-sonnet-5-5.jsonl) |
| Same reader, only the memory swapped: this repository / Hindsight / embedding baseline | **89.2%, 90.8%** / 89.6%, 91.0% / 73.0%, with median context of **14.8k** / 46.4k / 26.0k tokens | [details](#measured-same-reader-different-memory) |
| LLM or embedding calls to store a message | **0** | |
| Recall on one bank of 199,508 real chat messages (198M characters, 2.0 GB file) | median **83 ms** per `recall`, 134 ms including an 8k ledger (one laptop, one run) | [details](bench/perf/README.md) |
| Recall on a 10,000-message bank, v0.9.7 vs v0.9.6 vs v0.8.0 | median **33 ms** vs 181 ms vs 237 ms | [details](bench/perf/README.md) |

## Why use it

- **Nothing runs when you store.** No LLM call, no embedding, no background job: a message becomes a SQLite row and full-text index entries. Mem0, Zep/Graphiti, Letta, LangMem and Hindsight all call an LLM to extract or edit memories ([comparison](#compared-with-other-memory-tools)).
- **As accurate as an LLM-extraction memory, with a third of the context.** With the same reader, prompt and judge, this repository scored 89.2% and 90.8% in two runs and Hindsight scored 89.6% and 91.0%. None of the four pairings was significant (exact McNemar p = 0.20 to 1.0), and with GPT as the reader it was 88.0% against 88.2% (p = 1.0). The reader got a median of 14.8k tokens of context from this memory and 46.4k from Hindsight. Against an embedding baseline (73.0%) the gap is about 17 points and significant.
- **Close to the whole history, at a fifth of the tokens.** 90.6–91.4% with a 16k ledger against 92.4–92.6% with the full history in the prompt. The full history was ahead in all six pairings, by 1.0 to 2.0 points, and none was significant (p = 0.12 to 0.51). GPT read the same ledgers just as well (91.0–91.4% at 16k). Once the history no longer fits in the context window, the full-history option is gone; this memory keeps working (LongMemEval-M, about 1.5M tokens per question: 84.0% at 16k and 86.0% at 32k on 100 questions).
- **Nothing to run.** One SQLite file per bank, Node 22's built-in `node:sqlite`, zero npm dependencies, no server, no vector database, no API key. An MCP server, a CLI, and a `UserPromptSubmit` hook that searches before the model answers.
- **It says what it did not show.** The ledger ends with the sessions that did not fit the budget, and cut messages carry their full length, so the model knows when to look further instead of guessing.
- **Keeps what the user said apart from what the agent guessed.** Every state item is `confirmed` or `inferred`. Since 0.9.3, in banks that log the user's messages, an item is stored as `confirmed` only when its quote matches what the user actually typed. Changes are versioned, raw history is append-only, and any past state can be rebuilt.
- **Every number can be checked.** Every answer of every run is published, and the retrieval metrics run for free without an LLM.

## Where it is weaker (measured)

- **The Claude Code hook delivers a smaller ledger than the numbers above.** Claude Code moves a hook's output to a file when it is longer than 10,000 characters, so `auto-recall` caps its output at 9,500 characters (`recall.maxChars`). For English chat that is about 2,300 tokens, not 8,000. Run through the shipped hook command with its defaults, the same 500 questions scored **81.4% and 83.4%** on v0.9.9 and 76.8% and 77.4% on v0.9.7, all four runs on the same day (2026-12-21; paired p = 0.019 and 0.0011; [v0.9.9 r1](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.9-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.9-r2-haiku-5-5.jsonl), [v0.9.7 r1](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.7-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.9/same-day-2026-12-21/s500-hook8k-guide-v0.9.7-r2-haiku-5-5.jsonl)), against 89.2–90.6% with the full 8k ledger (2026-12-17). The same hook output scored between 80.6% and 85.2% on other days, so only runs of the same day are compared ([details](bench/longmemeval/README.md#v099-against-v097-on-the-same-day-2026-12-21)). On v0.9.7 most wrong answers had their evidence retrieved and then cut by the cap, so v0.9.9 narrows agent-reply excerpts when the cap binds, and every evidence message fit for 380 of 470 answerable questions instead of 308 ([details](bench/longmemeval/README.md#v099-where-the-evidence-is-lost-and-the-hook-path-2026-12-17)). When every evidence message fit, accuracy was about 95%; multi-session questions are still the weakest on this path (64.0% on 2026-12-21). For questions that need several sessions, call `context_recall` with a larger `budget`; the 9,500-character cap applies only to the hook.
- **Multi-turn chat (LoCoMo) is lower than single questions and also lost to the cap.** Over 300 questions in 30 continued sessions, recall on every prompt scored 74.0% and 72.0% in two runs, and the default later-prompt mode 72.7% and 74.0%. Without the 9,500-character cap the same questions scored 80.0% and 77.0% (paired p = 0.003 for every-prompt recall), which matches the 79.7% measured before the cap was added. [r1](bench/locomo/results/v0.9.7-r1-haiku-5-5.jsonl) · [r2](bench/locomo/results/v0.9.7-r2-haiku-5-5.jsonl)
- **Preference questions.** Single-session preference is the weakest type: 63–77% in the six runs above, against 83% with the whole history. In the same-reader comparison every memory scored 47–53% on it, Hindsight included.
- **Lexical search only.** On 430 questions reworded to avoid the evidence's words, the 8k ledger showed all the evidence for 52.6% of them (90.9% with the original wording); keyword sets in `queries` bring it back to 87.7% ([details](bench/longmemeval/paraphrase-preregistration.md)). Through the shipped hook, Haiku 5.5 answered 63.5% of these reworded questions correctly, against 84.9% and 85.8% for the same 430 questions as written; it searched again on 68% of them. Of the evidence words the rewording replaced, about two thirds were described in other words, a quarter became broader or narrower terms and a tenth synonyms, so a thesaurus can reach a third at most. A built-in WordNet synonym table gained 1.6 points on the reworded questions and lost 1.9 on the original wording, and is not shipped. A hook line asking the model to search again with keyword sets did not help either (62.3% vs 63.5%) ([causes and candidates](bench/longmemeval/paraphrase-fixes.md)).
- **Earlier headline numbers were a little higher.** The 92.6% and 92.0% runs of 2026-12-04 and 2026-12-07 stored sessions under the dataset's own names and ran on older code; the v0.9.7 runs use neutral names. Paired with the first v0.9.7 run the differences were not significant (p = 0.31 and 0.68), and a paired Codex test had found that the names make no measurable difference ([details](bench/longmemeval/README.md#paired-codex-evaluation)). Quote the v0.9.7 numbers.

## Benchmark: LongMemEval

![LongMemEval-S: accuracy and answer cost per question, this memory vs. the whole history in the prompt](bench/longmemeval/chart.svg)

[LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025) asks 500 questions about a user's past chat sessions. In the S set each question comes with about 48 sessions (~490 messages, ~115k tokens). Every message was stored as a raw event with **no LLM call**. To answer, the question itself is searched and the result, a 16k-token *memory ledger*, is attached to the prompt. The shipped `UserPromptSubmit` hook makes the same search, but in Claude Code its output is capped at 9,500 characters ([where it is weaker](#where-it-is-weaker-measured)). The model can search or expand further with two tools.

### Rerun on v0.9.7 (2026-12-17)

All 500 S questions, Haiku 5.5 answering with the answer rules, Sonnet 5.5 judging, sessions stored under neutral names (`S000001`, …). Every run is a separate file in [results/v0.9.7/](bench/longmemeval/results/v0.9.7/).

| LongMemEval-S, Haiku 5.5 | 16k ledger, 3 runs | 8k ledger, 3 runs | Hook command (9,500 chars), 2 runs | Whole history, 2 runs |
|---|---|---|---|---|
| **Accuracy** | **91.4 / 90.6 / 90.8%** | **90.6 / 90.0 / 89.2%** | 78.4 / 77.4% | 92.6 / 92.4% |
| single-session-user | 95.3–98.4% | 95.3–96.9% | 90.6–93.8% | 95.3% |
| single-session-assistant | 96.4–98.2% | 98.2% | 96.4–100% | 100% |
| single-session-preference | 63.3–70.0% | 73.3–76.7% | 60.0% | 83.3% |
| multi-session | 82.6–86.0% | 80.2–83.5% | 56.2–57.0% | 84.3% |
| knowledge-update | 100% | 95.8–98.6% | 91.7–93.1% | 100% |
| temporal-reasoning | 90.6–91.3% | 88.2–91.3% | 74.8–75.6% | 92.9% |
| abstention | 93.3% | 86.7–93.3% | 86.7–93.3% | 96.7% |
| Every evidence message in the ledger (of 470 answerable) | 461 | 442 | 308 | (all) |
| Median input tokens per question | 32.6k | 22.3k | 14.9k | 168.5k |
| LLM calls to store | 0 | 0 | 0 | |

- **Hook command on v0.9.9:** 81.4 / 83.4% against 76.8 / 77.4% for v0.9.7, all four runs on 2026-12-21 (paired p = 0.019 and 0.0011; multi-session 64.0%, temporal-reasoning 82.3%), with 380 of 470 answerable questions showing every evidence message ([details](bench/longmemeval/README.md#v099-against-v097-on-the-same-day-2026-12-21)). The column above is v0.9.7 on 2026-12-17; the same v0.9.9 hook output scored 84.0 / 85.2% on 2026-12-17 and 80.6% on 2026-12-18.
- **Run-to-run noise.** Between two runs of the same configuration 24 to 35 questions changed verdict; no two runs of the same configuration differed significantly (p ≥ 0.50).
- **16k vs 8k:** 1 point apart on average, not significant in any of the nine pairings (p = 0.09 to 1.0). 8k needs 10k fewer input tokens per question.
- **Against the whole history:** 1.0 to 2.0 points behind with 16k in all six pairings (p = 0.12 to 0.51), with 5.2 times fewer input tokens. The per-type columns for the whole history are from run 1.
- **Later prompts** (the question as a later prompt of a session, `laterBudget` 8000): 87.2% and 85.2% ([r1](bench/longmemeval/results/v0.9.7/s500-later-w10-b8000-r1-haiku-5-5.jsonl), [r2](bench/longmemeval/results/v0.9.7/s500-later-w10-b8000-r2-haiku-5-5.jsonl)); 85.8% on 2026-12-08.
- **LongMemEval-M**, 100-question sample: 84.0% at 16k and 86.0% at 32k ([16k](bench/longmemeval/results/v0.9.7/m100-ledger16k-guide-haiku-5-5.jsonl), [32k](bench/longmemeval/results/v0.9.7/m100-ledger32k-guide-haiku-5-5.jsonl)); 82.0% and 87.0% on 2026-12-04.
- **Sonnet 5.5**, 16k, 100-question sample: 97.0% ([file](bench/longmemeval/results/v0.9.7/s100-ledger16k-guide-sonnet-5-5.jsonl)). Haiku got 89 of the same 100 right in its first 16k run.

### Same measurements with GPT (Codex CLI)

The same 500 S questions, with GPT answering through the Codex CLI (`codex exec`, version 0.178.0, model `gpt-6.2-sol`, reasoning effort `low`, subscription login) and the **same Sonnet 5.5 judge**, so the numbers sit next to the Claude runs above. The reader got the same system text, question, ledger and memory tools (`--reader codex` in [run.mjs](bench/longmemeval/run.mjs) and [swap.mjs](bench/longmemeval/swap.mjs)). Files are in [results/v0.9.7/](bench/longmemeval/results/v0.9.7/) (`gpt-…`).

| LongMemEval-S, 500 questions | GPT (`gpt-6.2-sol`, low) | Claude Haiku 5.5 (above) |
|---|---|---|
| 16k ledger | **91.4%, 91.0%** | 91.4%, 90.6%, 90.8% |
| 8k ledger | **91.2%, 91.2% (455/499; one question kept timing out)** | 90.6%, 90.0%, 89.2% |
| Whole history in the prompt | 93.4%, 88.6% | 92.6%, 92.4% |
| Same reader, memory swapped: this repository / Hindsight / hybrid-search | **88.0%** / 88.2% / 69.3% (stopped at 287 of 500; this memory 83.3% on the same 287, p < 0.001) | 89.2%, 90.8% / 89.6%, 91.0% / 73.0% |

- **The ledger result carries over to another model family.** GPT scored 91.0–91.4% with the 16k ledger and 91.2% in both 8k runs, against 90.6–91.4% and 89.2–90.6% for Haiku. No pairing between GPT runs of the ledger configurations was significant (p ≥ 0.88).
- **Against Hindsight with GPT reading:** 21 questions right only with this memory, 22 only with Hindsight (p = 1.0), with a median 14.8k tokens of context against 46.4k.
- **Whole history with GPT was unstable.** The two runs scored 93.4% and 88.6%, a significant difference between identical runs (35 vs 11, p = 0.001). The second run hit "model is at capacity" errors and its median answer time doubled (7.8 s to 15.0 s); whether the service changed is unknown. Against the 16k ledger the first run was ahead (p = 0.08 and 0.09) and the second behind (p = 0.06 and 0.10), none significant.
- **Caveats.** Codex on this machine read its global instruction file (`~/.codex/AGENTS.md`), which asks for Korean replies, so GPT answered in Korean and the judge compared Korean answers with English gold answers. Codex has no turn limit like `--max-turns 12`. Codex counts input tokens differently (the two 8k runs reported medians of 56.9k and 17.8k), so token counts are not compared. The earlier Codex evaluation, judged by GPT itself with a different prompt, gave 93.6% for the 16k ledger ([Paired Codex evaluation](bench/longmemeval/README.md#paired-codex-evaluation)); with the Sonnet judge the first 16k run scored 91.4% (17 vs 6 questions, p = 0.035), so the choice of judge alone moves the score by about 2 points.

### Results of 2026-12-04 (dataset session names)

| LongMemEval-S, final configuration | Haiku 5.5, **all 500 questions** | Sonnet 5.5, 50-question sample |
|---|---|---|
| **Accuracy** | **92.6%** (463/500) | **94.0%** (47/50) |
| 95% confidence interval | 90.0–94.6 | 83.8–97.9 |
| single-session-user | 96.9% (62/64) | 100% (6/6) |
| single-session-assistant | 100% (56/56) | 100% (5/5) |
| single-session-preference | 86.7% (26/30) | 66.7% (2/3) |
| multi-session | 85.1% (103/121) | 91.7% (11/12) |
| knowledge-update | 100% (72/72) | 100% (7/7) |
| temporal-reasoning | 92.1% (117/127) | 92.3% (12/13) |
| abstention (unanswerable) | 90.0% (27/30) | 100% (4/4) |
| Mean answer cost per question (list price) | **$0.0065** | $0.086 |
| Median input tokens per question | 31.5k | 31.4k |
| Median latency | 7.6 s | 4.7 s |
| LLM calls to store ~490 messages | **0** (median 0.36 s) | **0** |

**Against the whole history in the prompt** (same 50 questions, same answer model, same judge):

| | agent-longterm-context | Full history in prompt |
|---|---|---|
| Sonnet 5.5 | 94.0% (47/50) at $0.086 | 94.0% (47/50) at $0.744 |
| Haiku 5.5 | 94.0% (47/50) at $0.0065 | 92.0% (46/50) at $0.254 |
| Median input tokens | 31k | 168k |

The accuracy is the same within the noise of 50 questions, and the answer costs 8.6 times less with Sonnet and 39 times less with Haiku. The full-history baselines were run without the answer rules described below. They also stop working once the history no longer fits in the context window.

### How the score was built

Each row is a measured run on all 500 questions with Haiku 5.5, except the first.

| Step | Accuracy | What changed |
|---|---|---|
| v0.1 | 68.0% (50 questions) | The agent searches by itself. Hits are 140-character snippets, scored by the number of matching words |
| Ranked search + auto-recall | 84.2% | BM25 fused with rarity-weighted word coverage. The question itself is the query, so the model no longer has to pick search words |
| **User ledger** | 90.0% | Matched sessions are shown whole on the user's side, in date order, with "N days ago" on each session |
| **Answer rules** | **92.6%** | Six rules for answering from memory, shipped as a skill. This run also has two small ledger changes made after the 90.0% run |
| Ceiling: answer sessions only | 91.4% without rules, 94.8% with | Perfect retrieval. The gap that is left belongs to the reader, not to the memory |

With the final configuration, the ledger showed **every** evidence message for 460 of the 470 answerable questions, and the model got 94.1% of those right. For the 10 questions where some evidence was missing, it got 30%.

**With a 4k ledger** (the hook default before 0.7.0) the same configuration scored **88.0% and 89.2%** in two runs. The ledger showed every evidence message for 403 of the 470 answerable questions; the model got 94 to 96% of those right and 48 to 49% of the other 67. At 4k most errors come from evidence that did not fit, at 16k from reading. These two runs stored sessions under neutral aliases, not the dataset's session names ([details](bench/longmemeval/README.md#the-4k-ledger-2026-12-07)).

### What the memory contributes, measured without an LLM

*Evidence completeness* is the share of questions for which every evidence message appears in the recall output at a given token budget. It needs no model and no money, and it runs on the whole set in minutes: `node bench/longmemeval/retrieval.mjs`.

| Token budget of the ledger | 4k | 8k | 16k | 24k | 32k | 48k |
|---|---|---|---|---|---|---|
| **S**: ~48 sessions, ~490 messages per question | 86.6% | 94.3% | 97.9% | | | |
| **M**: ~475 sessions, ~4,900 messages per question | 71.7% | 83.6% | 88.5% | 91.7% | 93.4% | 95.1% |

Rerun with v0.9.7 on 2026-12-17: S 85.7% / 94.0% / 98.1% at 4k / 8k / 16k, M 83.4% / 88.3% / 93.2% at 8k / 16k / 32k, all within 0.9 points of the table ([S](bench/longmemeval/results/v0.9.7/retrieval-s.jsonl), [M](bench/longmemeval/results/v0.9.7/retrieval-m.jsonl), one line per question).

The M set is about 1.5M tokens per question, more than the context window of the models used here, so there is no full-history baseline for it. Storing one M history takes about 3 seconds with no LLM call, and a search takes about 0.2 seconds.

**LongMemEval-M with an LLM** (stratified 100-question sample, Haiku 5.5, same answer rules):

| Ledger budget | Accuracy | 95% confidence interval | multi-session | Median input tokens | Answer cost per question |
|---|---|---|---|---|---|
| 16k | 82.0% (82/100) | 73.3–88.3 | 50.0% (12/24) | 32.2k | $0.0075 |
| 32k | 87.0% (87/100) | 79.0–92.2 | 62.5% (15/24) | 53.9k | $0.0139 |

The same 100 questions scored 91/100 on S at 16k. With ten times more history, 7 of the 9 questions lost at 16k are multi-session questions, where one missing session breaks a count. Session-level ranking was built to close this gap; measured on the real ledger it helped less than expected (see below).

### The three ideas

1. **Ranked lexical search, no embeddings.** Two rankings are fused with RRF: SQLite FTS5 BM25 over a Porter-stemmed word index, and the sum of rarity weights of the query words a message contains. Korean words go through a trigram index, because particles attach to nouns; predicate endings in the query are normalized ("배포하기" finds "배포했어요"). On S, answer sessions ranked in the top 10 for 90.9% of the questions. v0.1 reached 31.9%.
2. **The user ledger.** Showing each hit as an excerpt cuts the evidence: with excerpts, 45 of 74 wrong answers had an evidence message that was never displayed. The ledger shows every matched session instead, with all of the user's messages in full (they are 94% of the evidence and 13% of the text), the assistant's replies only where they matched, sessions in date order with the weekday and "N days ago", and a closing line that lists what did not fit.
3. **Answer rules.** With perfect evidence Haiku still missed 43 of 500, mostly by hedging a count, answering a recommendation generically, or treating "never mentioned" as zero. Six rules recovered 17 of those 43. They ship in [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md).

### Limits and caveats

- **The Sonnet number is a 50-question sample.** One question moves it by 2 points. A partial Sonnet run with an earlier wording of the rules scored 92.3% on 222 questions, where Haiku scored 89.6% on the same questions.
- **The answer rules were written after reading errors on this benchmark**, not on a held-out split. Two later rewordings were tried and dropped because they scored lower. Answers also vary from run to run: when 17 wrong Sonnet answers were simply rerun, 12 came out right. Treat differences under 2 points as noise. Three full 500-question runs of the final configuration scored 92.6%, 90.8% and 92.0%, with small ledger changes between them; between two of those runs, 339 questions got the same ledger and 16 of them still changed verdict.
- **The judge is Claude Sonnet 5.5** with the official LongMemEval judge prompts. The paper used GPT-4o. Each question was run once.
- **Lexical search misses different wording.** For 6 of the 470 answerable S questions the answer session shares no search word with the question ("siblings" versus "my brother"). The same happens when the question names a category and the history names only its members. The model can search again with other words, but there is no semantic search. The 6 come from the same questions the search was developed on, and LongMemEval questions mostly reuse the user's words. On a held-out set of 430 paraphrased questions, the 8k ledger showed all the evidence for 49.5% of them. With the original wording it was 90.9%. One retry with agent-written keyword sets (`queries`) brought it back to 91.6%, at twice the tokens. In a pre-registered follow-up, 2–3 keyword sets written before any search and sent with the first call gave 87.7% on the paraphrases. On the original wording they raised 90.9% to 93.7%, in one 8k ledger and without losing evidence. So every `context_recall` should carry `queries`. Widening the hook's own search with words from its top results (pseudo-relevance feedback, no model) was rejected: it reached +3.7 points on paraphrases and −1.9 on the original wording. The paraphrases were written to avoid the evidence's words, so this is a stress test, and the retry model often guessed the original words back. How often a real agent retries is not measured yet ([method and results](bench/longmemeval/paraphrase-preregistration.md)). A 0.9.9 breakdown found English word forms and number spellings almost never to blame (porter stemming already folds them); a WordNet synonym table, with or without one step of broader and narrower terms, was tested and rejected because it pushed answer turns out of the 8k ledger on the original wording ([causes and candidates](bench/longmemeval/paraphrase-fixes.md)).
- **Korean predicate endings are matched on the query side only.** Since 0.9.9 a Korean predicate in the query is normalized ("배포하기" → "배포", "고치기" → "고치", "고쳐", "고쳤"), so it finds "배포했어요" and "고쳤습니다". On 30 probe queries the target ranked in the top 3 for 29 instead of 11 ([probes](bench/korean-forms/)). The index is unchanged. It applies to the `focus` ledger's search (the hook's default, and `context_recall` with the recommended `"ledger": "focus"`), not to the `session` and `hits` ledgers or to state items. One-syllable stems ("빼기") and irregular verbs whose stem changes ("만들다" → "만든") are not covered. The probe set was written for this change; there is no independent Korean benchmark.
- **Longer histories need a larger budget**, as the M row shows. An offline experiment (118 M questions, a simplified model of the ledger) suggested that adding session-level BM25 to the session ranking would raise evidence completeness from 87.3% to 93.2% at 8k. Implemented on the current ledger (no schema change) and measured on all 470 answerable M questions, it did not reach its pre-registered target: 83.4% → 84.9% at 8k (p = 0.12) and 88.3% → 89.1% at 16k. At 4k it rose from 70.2% to 73.2% (p = 0.024), but 4k was not the pre-registered metric. It is not shipped ([#7](https://github.com/kimseungdae/agent-longterm-context/issues/7)).
- **Token budgets are character-based estimates.** For this data the real token count was about 1.4 times the estimate, and the Claude Code CLI adds about 10k tokens of its own to every call, the baselines included.
- **Other systems publish their own numbers.** Hindsight, for example, reports 83.6–91.4% depending on the answer model in its technical report (arXiv 2512.12818) and 94.6% on its public page. Those runs used different answer and judge models, so they are not directly comparable with the tables above.
- This benchmark exercises raw-history recall only. The state operations are not used in it.

How to reproduce, the judge prompts, and every answer of every run: [bench/longmemeval/](bench/longmemeval/).

---

## Quick install details

Requires **Node.js 22.13+**. No npm packages (`npm install` is not needed).

### Let your agent do it

Tell your coding agent:

```
Clone https://github.com/kimseungdae/agent-longterm-context and install it by following AGENTS.md. Use the bank name my-project.
```

The agent-facing steps are in [AGENTS.md](AGENTS.md): numbered commands, how to verify each one, and the rules for using the tools.

### Recommended coding setup (v0.8.0)

Copy [examples/config.json](examples/config.json) to `~/.agent-longterm-context/config.json` and replace the path with your home or project folder (`auto-recall` also uses these defaults out of the box):

```json
{
  "banks": { "/ABSOLUTE/PATH/TO/YOUR/HOME": "agents" },
  "recall": {
    "ledger": "focus",
    "budget": 8000,
    "laterBudget": 8000,
    "maxChars": 9500,
    "projectScope": "prefer",
    "injectConfirmed": true,
    "laterMode": "pointers"
  }
}
```

- **Precision gate** (on by default): auto-recall leaves out state items, session excerpts and work-trace lines that match only common prompt words. It lists their titles in one `Possible matches (weak, not attached)` line (on later prompts, in the existing line of weakly matched items), and when every match is weak it attaches only a short `<memory pointer>` that says to call `context_recall`. Strong matches are attached as before. Turn it off with `"gate": false` in `recall`, `ALC_RECALL_GATE=off`, or `--no-gate`; fix the thresholds with `"gate": {"minSupport": 5, "minTermWeight": 2.5}`.

ALC itself makes **zero LLM calls** and attaches this ledger to whichever model your client already uses (higher-tier models such as Opus, Sonnet, or `gpt-6.2-sol` read the same ledger directly; on LongMemEval-S 50-question `focus @6k` evaluations, lightweight readers also scored 88.0% with `gpt-6-luna` (`low`) and 86.0% with `claude-haiku-5-5`).

### Install it yourself

```sh
git clone https://github.com/kimseungdae/agent-longterm-context.git
cd agent-longterm-context
node bin/alc.mjs doctor          # last line: 모두 통과 (all checks passed)
npm test                         # optional

# register with Claude Code (this project only)
claude mcp add agent-longterm-context -- node "$(pwd)/src/mcp.mjs" --bank my-project
```

Then add the auto-recall hook, which is the configuration the benchmark measures. In the project's `.claude/settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<REPO>/bin/alc.mjs\" auto-recall --bank my-project --log --budget 8000" } ] }
    ]
  }
}
```

Every message the user sends is searched first and the ledger is attached, and `--log` stores the message for later sessions. The default first-prompt budget is 8,000 (4,000 before 0.7.0). Across 4k–32k, 8k is where the gain per extra token drops: the share of answerable LongMemEval questions whose evidence is fully shown goes 85.7% → 94.0% (S) and 70.2% → 83.4% (M) from 4k to 8k, then rises about 4 times more slowly per token (S 98.1%, M 88.3% at 16k). At 4k, answer accuracy was 88.0–89.2% against 92.0–92.6% at 16k. The benchmark used 16,000. [docs/clients.md](docs/clients.md) covers other clients (Codex, Cursor), scopes, and a SessionStart hook that injects the state. Since 0.6.0 the hook recalls in full once per session (`recall.firstPromptOnly`, default on). Later prompts search again and attach only new past context that matches strongly (weight ≥ `laterMinWeight`, which by default grows with bank size from 4.5 to 20; at `laterBudget` 8000); otherwise a one-line reminder to use `context_recall`. On a later prompt, a stored item is attached in full only if it shares at least two distinct words with the prompt, and at most 3 such items are attached per prompt. Every other match is listed as a one-line pointer (`#id subject`), up to 5, and then `+N more`. A pointer is shown once per session. On a time-blocked replay of 150 real prompts, this attached 114 items in full instead of 252 (15.3k instead of 33.0k tokens), and no matching item was dropped without a pointer or count, against 167 before ([CHANGELOG](CHANGELOG.md#091--2026-12-11)). On real sessions this attaches about 72% less than recalling on every message; when it attaches, accuracy matches every-prompt recall on LongMemEval (92.0% vs 93.8%) and multi-turn LoCoMo (92.0% vs 92.0%). Set `"firstPromptOnly": false` in `<ALC_HOME>/config.json` or pass `--every-prompt` to recall in full on every message. The first prompt also starts with the end of the most recent human session of the same git project (last requests and final answers, at most `continuationBudget` 1,400 tokens), whatever the prompt says; replaying real transcripts, first-prompt search never brought back the work being continued, and this block did in 8 of 9 sessions. Turn it off with `"continuation": false`. All evaluations: [bench/session-recall/README.md](bench/session-recall/README.md).

You can also use it from the CLI only:

```sh
node bin/alc.mjs log    --bank my-project --role user --text "Let's use SQLite for the DB" --session s1
node bin/alc.mjs recall --bank my-project "which DB are we using?"
node bin/alc.mjs apply  --bank my-project --event-role user --event-text "Let's use SQLite for the DB" \
  --ops '[{"op":"ADD","kind":"decision","subject":"storage","body":"Use SQLite","certainty":"confirmed"}]'
node bin/alc.mjs state  --bank my-project --budget 1500
```

### Bring in existing memory

`alc migrate` copies memory you already have. It only shows the plan until you add `--apply`, and running it again adds nothing new.

```sh
node bin/alc.mjs migrate all                       # plan: Claude Code memory files, Hindsight, past transcripts
node bin/alc.mjs migrate claude-memory --apply     # ~/.claude/projects/*/memory/*.md → state items
node bin/alc.mjs migrate hindsight --apply --map project:WEB=web   # Hindsight core pages → inferred state items
node bin/alc.mjs migrate transcripts --apply       # Claude Code and Codex transcripts you ran yourself → raw history
```

- **claude-memory**: `feedback` and `user` memories become confirmed items, `project` and `reference` memories become inferred items. The bank comes from the project's work folder.
- **hindsight**: only core pages (component, concept, convention, decision) move, as inferred `fact` items. Feature-work pages stay behind: on 69 real coding questions they raised accuracy only from 11.6% (no memory) to 15.9%. The full pages are saved to `<ALC_HOME>/migrate/`. `--map` routes a Hindsight bank or tag to a bank.
- **transcripts**: only sessions a person opened (Claude Code CLI, desktop, or IDE; Codex TUI/CLI). Runs started through the SDK (`claude -p`, entrypoint `sdk-*`) or `codex exec`, and Codex subagents, carry no user words and repeat what the parent session already holds, so `--include-automated` is opt-in.
- Banks follow the hook rule: `--bank` > `ALC_BANK` > folder mappings in `config.json` (with mappings, only mapped folders are imported) > `default`. An edited source updates its item instead of adding a new one, and items a user rejected, replaced, or confirmed are left alone. A state item already migrated into another bank stays there and is updated there (`다른 뱅크에 있음`); if another bank cannot be read, nothing is written.
- **Before `--apply`**: map each project folder to its bank in `config.json` first. Hooks with a per-project `--bank` alone do not tell migrate where a folder belongs, so everything lands in `default`. Transcript import is tracked per bank, so changing a mapping after importing transcripts imports them again into the new bank. If a hook already logs prompts (`auto-recall --log`), migrated transcripts repeat those prompts.

Tool definitions (titles, descriptions, input schemas) and the MCP server instructions are in English. Tool output is currently written in Korean (section titles and labels such as `10일 전`, "10 days ago"). The benchmark ran with these labels.

---

## Concepts

### 1. Raw history, ranked search, and the ledger

Raw events are append-only: triggers forbid updating or deleting them. `context_recall` searches state items, probes, and raw events, and returns the raw events as a ledger (see *The three ideas* above). `context_read` expands a message to its full text with the neighbouring turns. Search is lexical, in English and Korean. It is not semantic. Korean particles and, in the `focus` ledger, predicate endings are matched ("토큰은" ↔ "토큰을", "배포하기" ↔ "배포했어요").

**Ticket continuation and handoff notes (0.9.6).** When a board starts a prompt with `[티켓 세션 DEMO-42]`, the previous-session block looks for work on the same ticket in the same project. A new ticket with no previous session starts without that block. Ordinary sessions continue from ordinary sessions. Recall shows a matching excerpt from a long handoff note. Use its event ID with `context_read` to expand it.

**Historical recall (0.9.5).** When a passage recurs in multiple projects or on different dates, `focus` can return the occurrence within the requested scope. An older commit hash remains searchable even if a later deployment message changes only the hash. Back up your bank before upgrading and restart your MCP client. On first open, existing banks rebuild the passage index from their original events (schema 4). The rebuild took 9.4 to 19.9 s on a 489 MB bank copy, longer than hook timeouts (15 s for `UserPromptSubmit` in `examples/claude-settings.json`, 10 s for recall in the Pi and Hermes integrations). Since 0.9.9 the rebuild commits every 1,000 events and resumes where it stopped. A hook spends at most about 4 s on it (the transcript import 20 s), then attaches one line saying memory was not searched, and the next prompts continue; a killed process loses at most one chunk. To finish it at once, open the bank outside a hook (`node bin/alc.mjs state --bank <BANK>`); `alc doctor` lists banks that still need it ([measurement](bench/perf/README.md#schema-upgrade-on-a-large-bank-2026-12-18)). The upgrade is one-way: older versions cannot open a schema 4 bank, so restore the backup to go back.

**Template lines (0.9.4).** Relay headers and session instructions that a bot repeats on every user message are not content. The auto-recall hook drops a line from the query when three or more earlier user messages start with the same words. A line right next to such a line (blank lines skipped) is also dropped when it repeats only twice, or when it is a short label such as "User comment:". When raw messages go into the recall ledger, lines of five or more words that occur in three or more of the latest 400 user messages or notes are folded into one `[N template lines folded]` marker (shown in Korean), and a message that matched only on such lines is left out. A message is not folded when nothing would remain. Stored events are unchanged; `context_read` shows the full text. Digits count as one word, so lines that differ only in a time, an id or a ticket number are the same template.

### 2. Current understanding state and state operations

The state is updated incrementally when something is written, and at read time it comes first. An item is one of `constraint / goal / decision / preference / fact / intent / question`. It holds conditions, criteria, and open issues, not just conclusions.

| Operation | Behaviour |
|---|---|
| `ADD` | New item |
| `UPDATE` | Creates a new version and marks the old one `superseded`; the lineage is kept |
| `CONFIRM` | Turns an `inferred` item into a `confirmed` one |
| `REJECT` | Rejects an item or abandons a branch. A reason is required. Nothing is deleted |
| `LINK` | Relation between items (`causes` `depends_on` `supports` `contradicts` `related`) |
| `BRANCH` / `MERGE` | Explore an alternative on a branch, then merge it into main. The merge is refused as a conflict if main changed after the branch was made |

All operations in one call are applied **atomically**: if one fails, all are rolled back. Every operation is logged. From that log you can rebuild the state at any past time (`STATE at`) and the difference between two times (`DIFF`). See [docs/context-state-engine.md](docs/context-state-engine.md) and [docs/implementation.md](docs/implementation.md).

### 3. Confirmed vs inferred

Every item carries a `certainty` (`confirmed` | `inferred`), and there is no default. The state output shows the two in separate sections. Inferred items are marked "not confirmed by the user; do not treat as fact".

**Provenance check (0.9.3).** Confirmed items are injected at the start of every session. Text an agent read in a tool result or a web page must therefore not be stored as a confirmed user rule. The auto-recall hook (`--log`) and the transcript import mark the user messages they store as trusted (`event_trust`). The check is on once the bank holds a trusted user message from the hook (`--log`). The transcript import marks messages only after the turn ends, so with the import alone a same-turn confirmed write that quotes the user verbatim would also be downgraded. Once the bank holds one hook-logged message, the check stays on for every client of that bank: use `--log` on every client that shares a bank, or on none. If clients differ, or `--log` was dropped later, set `"provenance": "off"` in `<ALC_HOME>/config.json` and restart the MCP client (the MCP server reads the config once at startup). When the check is on, a confirmed `ADD` or `UPDATE` through `context_apply` needs a source the user actually typed. The source is either a trusted message id in `events`, or an `event` whose every line occurs in a trusted user message. Quotes, spacing, case and a leading `[tag]` are ignored in that comparison. Otherwise the item is stored as `inferred`, which is not auto-injected, and the result says so. `CONFIRM` without such a source is refused. Messages written through `context_log` or `context_apply` are never trusted. The check proves that the cited words came from the user. It does not prove that the item's body restates them faithfully: the history shows both side by side. Banks without a hook-logged message are not checked. Messages stored before 0.9.3, and messages that the Pi and Hermes integrations store with `alc log`, are not marked as trusted, so with the check on their confirmed writes are stored as inferred. Measured on the author's bank: of the 44 confirmed operations agents wrote before this check, 21 pass and 23 would have been stored as inferred. Of those 23, 8 quoted the user and then added the agent's own note in the same quote (the note now goes in `reason`). 10 were answers to a question tool, which the transcript import already captures as confirmed. 4 predate message logging. 1 cited the agent's own note.

**Machine prompts.** Some user lines are written by tools, not people: Claude Code subagent reports and messages from other sessions (the hook receives them starting with `<agent-message …>` or `<cross-session-message …>`; the transcript puts `Another Claude session sent a message:` in front), `<task-notification>`, and prompts that Orca sends. Auto-recall skips them, the transcript import does not store them, and ledgers leave them out. Only the start of the prompt counts, so a typed prompt that quotes these tags later still gets recall. To add prompts that your own automation sends, list their prefixes in `<ALC_HOME>/config.json`:

```json
"machinePrompts": [ { "prefix": "Work only the assigned item", "kind": "worker" } ]
```

A user line that starts with a prefix (leading whitespace ignored) is handled the same way. With `kind` (`worker` or `automation`), continuation also skips sessions that start with it. Passage indexing at write time checks only the built-in list, so a configured prefix never changes what gets indexed. Restart the MCP client after a change.

### 4. Failure-first index (probes)

A question the state could not answer, or answered wrongly, is stored as a probe and linked to the item or event that held the answer. When a similar question comes later, search points there. See [docs/failure-first-index.md](docs/failure-first-index.md).

### 5. Level of detail and token budget

Only the resolution that is needed gets loaded: item summary → change history → raw text. Output is filled in priority order within a token budget, and whatever did not fit is reported, never dropped silently. See [docs/associative-memory.md](docs/associative-memory.md).

## Tools (MCP and CLI)

| Tool | What it does |
|---|---|
| `context_recall` | Ranked search over items, probes, and raw events. Raw events come back as a ledger, with time range and budget. `queries` adds keyword sets the agent chooses (synonyms, broader or narrower terms, concrete names). Since 0.9.2 the tool description, server instructions and hook reminder ask for 2–3 sets on every call, from the first one ([measured](bench/longmemeval/paraphrase-preregistration.md#follow-up-results-2026-12-11)); `skip_sessions` leaves out sessions already seen |
| `context_read` | Full text of raw events plus the neighbouring turns of the same session |
| `context_log` | Records a raw event only |
| `context_state` | Current (or `at` a past time) understanding state, within a token budget |
| `context_apply` | Applies several state operations atomically and links the triggering `event` as their source |
| `context_history` | All versions of an item, with its operations, reasons, relations, and sources |
| `context_probe` | Registers an unanswered question and links where the answer was |
| `context_diff` | State difference between two times |

The CLI adds `alc auto-recall` for the hook. Input formats are in [AGENTS.md](AGENTS.md) §3, and behaviour details are in [docs/implementation.md](docs/implementation.md).

---

## Compared with other memory tools

### At a glance

What each project's own documentation says, read on 2026-12-17. Only the left column was tested here; the others summarize the linked pages.

| | agent-longterm-context | [Mem0](https://github.com/mem0ai/mem0) (open source) | [Zep](https://www.getzep.com/) / [Graphiti](https://github.com/getzep/graphiti) | [Letta](https://github.com/letta-ai/letta) (MemGPT) | [LangMem](https://github.com/langchain-ai/langmem) | [Hindsight](https://github.com/vectorize-io/hindsight) | [Claude Code memory](https://code.claude.com/docs/en/memory) |
|---|---|---|---|---|---|---|---|
| LLM call when storing | **None** | Yes: fact extraction ([quickstart](https://docs.mem0.ai/open-source/python-quickstart): `gpt-5-mini` by default) | Yes: "You supply the graph database, LLM, and embedder" | Yes: the agent edits its memory blocks with tool calls | Yes: a background manager "extracts, consolidates, and updates" | Yes: "retain uses an LLM to extract key facts" | The model writes markdown files itself |
| Embeddings | **None** (lexical: BM25 + rarity-weighted coverage) | Yes (`text-embedding-3-small` by default) | Yes | Archival memory is a vector store | Through the LangGraph store's index | Yes (semantic + BM25 + graph + temporal) | None |
| What you run | **One SQLite file per bank**, Node 22 built-in, 0 npm dependencies | Python, Qdrant + SQLite by default, OpenAI key by default | Python 3.11+, a graph database (Neo4j, FalkorDB, Neptune or Relate) | A Letta server | Python, a LangGraph store (in-memory or Postgres) | PostgreSQL + pgvector, or an embedded Postgres in Docker | Built in |
| Raw history kept | **Every message, append-only** | Extracted facts and a change history | Not checked | Past messages (recall memory) | Extracted memories | Extracted facts and observations | Only what the model wrote down |
| Recall before the model answers | **`UserPromptSubmit` hook, 0 LLM calls** | API call | API call, or its reference MCP server | The agent searches with tools | The agent searches with tools | Hook or API | `CLAUDE.md` and the first 200 lines / 25 KB of `MEMORY.md` load at start; no search |
| Confirmed vs inferred | **Required on every state item; `confirmed` checked against the user's own words** | Not described | Not described | Not described | Not described | Not described | Not described |
| License | MIT | Apache-2.0 | Apache-2.0 | Apache-2.0 | MIT | MIT | Anthropic's terms (part of Claude Code) |

"Not described" means the pages linked above do not mention it, not that the feature is absent.

### Published numbers from other projects (not comparable)

Each project measures with its own answer model, judge and setup, so these numbers cannot be ranked against each other or against this repository's. They are listed with their sources so you can read the conditions.

| Project | Reported | Conditions, as published |
|---|---|---|
| Mem0 | LongMemEval 94.4% (472/500), LoCoMo 92.5% | Mem0 platform, top-200 retrieval ([memory-benchmarks](https://github.com/mem0ai/memory-benchmarks), [research page](https://mem0.ai/research-3)); the platform tables do not name the answer or judge model. Self-hosted open source with GPT-5 as extractor, answerer and judge: 91.0% |
| Zep | LongMemEval-S by question type, e.g. temporal reasoning 62.4% vs 45.1% for the full history | GPT-4o answering, unnamed LLM judge, 2025 ([blog](https://www.getzep.com/blog/state-of-the-art-agent-memory/), [paper](https://arxiv.org/abs/2501.13956)) |
| Hindsight | LongMemEval-S 94.6% | Gemini 3.1 Pro answering, Agent Memory Benchmark ([AMB](https://github.com/vectorize-io/agent-memory-benchmark)) |
| Letta | No LongMemEval number found. Its LoCoMo filesystem post could not be read here (HTTP 403) | |
| LangMem, Claude Code memory | No benchmark numbers published | |
| **This repository** | LongMemEval-S 90.6–91.4% (three runs) | Haiku 5.5 answering, Sonnet 5.5 judging with the official prompts, 16k ledger attached in full (see [above](#highlights-v097-measured-2026-12-17)) |

Only Hindsight could be compared under the same conditions here, because AMB publishes the exact context Hindsight retrieved for every question. Mem0, Zep, Letta and LangMem need an LLM (and for Mem0 and Zep an OpenAI key by default) to store the 500 haystacks, so they were not run.

### Measured: same reader, different memory

Published accuracies cannot be compared when the answer models differ. So here only the memory changes. AMB publishes, for every question, the exact context each system retrieved. That context, and this repository's 16k ledger, went into AMB's own LongMemEval answer prompt (copied verbatim), were answered by Claude Haiku 5.5, and were scored by the official LongMemEval judge prompts with Sonnet 5.5. All 500 LongMemEval-S questions, two runs per memory on 2026-12-17 with v0.9.7 (one run for hybrid-search).

| | agent-longterm-context | Hindsight | hybrid-search (AMB baseline) |
|---|---|---|---|
| **Accuracy, run 1 / run 2** | **89.2% / 90.8%** | **89.6% / 91.0%** | **73.0%** |
| 95% confidence interval, run 1 | 86.2–91.6 | 86.6–92.0 | 68.9–76.7 |
| Context per question (median, chars / 4) | **14.8k tokens** | 46.4k tokens | 26.0k tokens |
| Work done to store | SQLite inserts, no LLM, no embedding | LLM extraction | Dense + sparse embeddings |
| Time to store all 500 haystacks | **1.1 min** (2026-12-07 run, one laptop) | 8.4 h (published AMB run) | 16.1 h (published AMB run) |
| Retrieval per question (median) | 22 ms (2026-12-07 run, in process) | 675 ms (published, over HTTP) | 1,218 ms (published) |

Files: [alc r1](bench/longmemeval/results/v0.9.7/swap-s500-alc-r1-haiku-5-5.jsonl) · [alc r2](bench/longmemeval/results/v0.9.7/swap-s500-alc-r2-haiku-5-5.jsonl) · [Hindsight r1](bench/longmemeval/results/v0.9.7/swap-s500-hindsight-r1-haiku-5-5.jsonl) · [Hindsight r2](bench/longmemeval/results/v0.9.7/swap-s500-hindsight-r2-haiku-5-5.jsonl) · [hybrid-search](bench/longmemeval/results/v0.9.7/swap-s500-hybrid-search-r1-haiku-5-5.jsonl)

- **Against Hindsight there is no measurable difference.** In the four pairings of the two runs each, the questions only one side got right were 19 vs 21, 15 vs 24, 23 vs 17 and 16 vs 17 (exact McNemar p = 0.88, 0.20, 0.43, 1.0). The same reader with the same memory changed its verdict on 24 questions between two runs, so run-to-run noise is about as large as the gap. The reader got about a third of the text from this memory.
- **Against the embedding baseline the gap is large and significant:** 97 and 100 questions only this memory got right against 16 and 11 only hybrid-search did (p < 10⁻¹¹), mostly temporal reasoning (89.8–92.9% vs 44.1%) and knowledge updates (98.6–100% vs 70.8%).
- **By type** the two memories trade places: this memory was ahead on knowledge updates (98.6–100% vs 95.8–97.2%) and abstention (93.3% vs 86.7%), Hindsight on single-session user (98.4–100% vs 95.3–96.9%) and temporal reasoning (92.1–94.5% vs 89.8–92.9%). Single-session preference was 47–53% for both.
- **With GPT reading** (`gpt-6.2-sol` through the Codex CLI, same judge): this memory 88.0%, Hindsight 88.2%, 21 vs 22 questions right only on one side (p = 1.0) ([details](#same-measurements-with-gpt-codex-cli)).
- **Earlier runs.** On 2026-12-07 the same comparison gave 89.2% for this memory (current code then) and 90.6% for Hindsight, with 0.2.0 at 88.2% ([files](bench/longmemeval/results/)).

Caveats. In Hindsight's own run Gemini read the JSON of Hindsight's recall response; here the reader gets the `context` string AMB stored, which carries the same facts in a different layout. All three used the question date AMB used (midnight UTC). Store and retrieval times are not from the same machine. The 22 ms is for LongMemEval haystacks (about 50 sessions of chat per question); on one bank of 199,508 messages a `recall` took 83 ms at the median ([bench/perf](bench/perf/README.md)). On the author's real coding bank (2,663 messages, many of them long pasted outputs, 3,791 passages), the same `recall` call over the last 293 user prompts took 470 ms at the median, 1.6 s at the 95th percentile and 2.0 s at the 99th (in process, one laptop, two runs, before v0.9.7). With this repository's own answer rules instead of AMB's generic prompt, the same ledger scores 90.6–91.4% (see above). The method is in [bench/longmemeval/README.md](bench/longmemeval/README.md#same-reader-different-memory).

### Design

[Hindsight](https://github.com/vectorize-io/hindsight) is an open-source (MIT) agent memory system. The Hindsight column below summarizes its public docs; this repository has not verified it.

| Aspect | Plain RAG | Hindsight (public docs) | agent-longterm-context |
|---|---|---|---|
| LLM calls to store | Embedding calls | LLM extraction for every retained message batch | **None.** Plain SQLite inserts |
| What is stored | Document chunks | Facts, time, entities, relations, observations, mental models | Raw events, plus state items (kind, subject, body, certainty) |
| Search | Semantic | Semantic + BM25 + graph + temporal, rank fusion, cross-encoder rerank | Lexical only: BM25 + rarity-weighted coverage, fused |
| What the model reads | Top chunks | Retrieved facts | A ledger: matched sessions with the user's side in full, in date order |
| Inferred vs confirmed | No distinction | Not found in the public summary | `certainty` is required; switched with `CONFIRM` / `REJECT` |
| History | Overwrite or append | Observations keep evidence and change history | Version lineage, operation log, and raw events; past states can be rebuilt |
| Runtime | Vector DB | PostgreSQL + pgvector, MCP endpoint | One SQLite file per bank, MCP stdio, zero dependencies |

## Status

| | |
|---|---|
| Implemented | SQLite store (events, items, operations, relations, branches, probes). Ranked search and the user ledger. Auto-recall hook. Atomic application of all 7 state operations. Confirmed/inferred split. Past state and diff. Korean and English lexical search. Approximate token budget. MCP stdio server (no SDK). CLI. Install doctor |
| Verified | 235 tests. LongMemEval-S on all 500 questions with Haiku 5.5: 16k and 8k ledgers, the shipped hook command and the whole history, two or three runs each. GPT (Codex CLI) on all 500, Sonnet 5.5 on a 100-question sample, the same reader with Hindsight and an embedding baseline, LongMemEval-M on 100, multi-turn LoCoMo, retrieval metrics on S and M without an LLM. Recall time up to 199,508 messages and the schema upgrade on a 182,000-message bank |
| Not yet verified | Whether the state operations improve judgment over raw-history search on real long-term conversations. The benchmark stores raw history only |
| Left out | Semantic search, automatic extraction, multi-hop CAUSE/EFFECT, an operator DSL, nested branches, a raw-event retention policy ([details](docs/implementation.md)) |

## Roadmap

1. **The hook path behind the full ledger.** The shipped hook command (8k budget, 9,500-character cap) scored 81.4% and 83.4% (2026-12-21) against 89.2–90.6% for the 8k ledger without the cap (2026-12-17). The cap still leaves out evidence on 90 of the 470 answerable questions, and multi-turn LoCoMo loses 3–8 points to it. Splitting the hook output over several hooks printed every evidence message for 428 instead of 380 questions, but four hook processes per prompt missed the pre-registered latency criteria, so it is not shipped ([record](bench/perf/results/hook-parts-v0.9.9/README.md)). Next: let the model read the rest of the first-prompt ledger through a tool (resume).
2. **Preference questions** stay the weakest type (60–63% on the hook path, 63–77% with the 8k and 16k ledgers, 77–83% with the whole history). With the 16k ledger every wrong answer had its evidence in front of the model ([analysis](bench/longmemeval/advice-rule-preregistration.md)).
3. **Full 500 questions with Sonnet.** Only a 100-question sample has been run (97.0%).
4. **State operations on the benchmark**: measure state + raw search against raw search alone, especially on knowledge-update and temporal questions.
5. **Retrieval misses in real sessions.** The paraphrase stress test is done (see *Limits and caveats*). Still open: label 50–60 later prompts from real sessions with the stored items they needed, and report pointers and missed items as a pair; and measure how often an agent actually sends `queries` now that the tool asks for them on every call. With telemetry on, each tool call is logged to `<ALC_HOME>/logs/tool-calls.jsonl` with the number of keyword sets but not the query text.
6. **The later-prompt gate at scale.** Recall time is measured up to 199,508 messages (median 83 ms); how often the gate attaches on a bank that size is not. The gate reaches its cap of 20 at about 44k passages.
7. English tool output.
8. Feature candidates, added only if evaluation shows they are needed: a semantic search path, multi-hop relations, point-in-time indexes.

All results are published as measured, including failures and unfavourable numbers.

## Docs

The design docs are in Korean.

- [docs/overview/alc-overview.pdf](docs/overview/alc-overview.pdf) — architecture and principles with diagrams, every experiment so far, comparison tables (Korean; updated on every major release)
- [CHANGELOG.md](CHANGELOG.md) — release notes
- [AGENTS.md](AGENTS.md) — install steps and tool rules for agents
- [bench/longmemeval/](bench/longmemeval/) — benchmark runner, judge prompts, raw results
- [docs/clients.md](docs/clients.md) — Claude Code, Codex, and Cursor setup; hooks
- [docs/implementation.md](docs/implementation.md) — spec (data model, operation semantics, search, ledger, budget, MCP)
- [docs/context-state-engine.md](docs/context-state-engine.md) — context state engine design
- [docs/failure-first-index.md](docs/failure-first-index.md) — failure-first index
- [docs/associative-memory.md](docs/associative-memory.md) — associative memory, LOD, query operators
- [docs/experiments.md](docs/experiments.md) — earlier synthetic experiments and their limits
- [skills/agent-longterm-context/SKILL.md](skills/agent-longterm-context/SKILL.md) — Claude Code skill: tool rules and the answer rules

## License

MIT — [LICENSE](LICENSE). Copyright (c) 2026 kimseungdae
