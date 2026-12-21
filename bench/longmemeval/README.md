# LongMemEval benchmark

This folder holds the runner, the judge prompts, and every answer of every run behind the numbers in the main [README](../../README.md#benchmark-longmemeval). The benchmark is [LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025).

## Method

For each question:

1. **Store.** Every turn of every haystack session goes into a fresh bank as a raw event. Its timestamp is the session date. Turns longer than 20,000 characters are split into consecutive events, so nothing is dropped. No LLM is called.
2. **Answer.** `claude -p` runs with no built-in tools, no user or project settings, no CLAUDE.md, and an empty working directory. There are three modes:
   - `--mode auto` (the published configuration). The question is searched first and the recall output, a memory ledger of `--auto-budget` tokens, is attached to the prompt. This is what the `UserPromptSubmit` hook does in real use. The model also has two tools from this repo's MCP server, `context_recall` and `context_read`.
   - `--mode alc`. Nothing is attached. The model has the same two tools and must search by itself.
   - `--mode full`. Every session is put in the prompt (the long-context baseline). With `longmemeval_oracle.json`, which holds only the answer sessions, this mode measures the reading ceiling.
3. **Answer rules (`--guide`).** Six rules for answering from memory are appended to the system prompt. The same text is used in every mode, and it is the "answering from memory" section of [the skill](../../skills/agent-longterm-context/SKILL.md).
   `--multi` adds one more rule (not part of any published run yet): when a session was left out or the ledger does not show what the question asks about, call `context_recall` once more with 3 to 5 keyword sets in `queries`, the sessions already seen in `skip_sessions`, and a budget of 8000 ([#13](https://github.com/kimseungdae/agent-longterm-context/issues/13)).
4. **Limits.** `--max-turns 12` and `--max-budget-usd 0.5` per question. If either is hit, the question is scored **wrong** without asking the judge. This did not happen in any published run of the final configuration.
5. **Judge.** The official LongMemEval yes/no prompts, copied verbatim into [judge.mjs](judge.mjs). Only the judge model differs from the paper, which used GPT-4o.

`sample.mjs` picks a seeded, stratified sample: each question type, including the abstention (`_abs`) questions, keeps its share of the 500. The data file is streamed, so the 2.7 GB M file runs in the same way as S.

## Run it

Requirements: Node 22.13+. The paid runs also need the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code), logged in with a subscription or `ANTHROPIC_API_KEY`.

```sh
# data: S is ~277 MB, oracle ~15 MB, M ~2.7 GB
BASE=https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main
curl -L -O $BASE/longmemeval_s_cleaned.json
curl -L -O $BASE/longmemeval_oracle.json
curl -L -O $BASE/longmemeval_m_cleaned.json
```

**Free: retrieval metrics, no LLM.** A few minutes on S, roughly half an hour on M.

```sh
node bench/longmemeval/retrieval.mjs --data longmemeval_s_cleaned.json --types
node bench/longmemeval/retrieval.mjs --data longmemeval_m_cleaned.json --budgets 8000,16000,32000 --types
```

**Paid: the published configuration.** The 500-question Haiku run cost $3.24 for answers and $2.86 for the Sonnet judge at list prices.

```sh
node bench/longmemeval/run.mjs --mode auto --auto-budget 16000 --guide --data longmemeval_s_cleaned.json --n 500 --model claude-haiku-5-5  --out runs/s500-haiku
node bench/longmemeval/run.mjs --mode auto --auto-budget 16000 --guide --data longmemeval_s_cleaned.json --n 50  --model claude-sonnet-5-5 --out runs/s50-sonnet

# baselines: whole history in the prompt, and answer sessions only
node bench/longmemeval/run.mjs --mode full --data longmemeval_s_cleaned.json --n 50  --model claude-haiku-5-5 --out runs/s50-full-haiku
node bench/longmemeval/run.mjs --mode full --data longmemeval_oracle.json    --n 500 --model claude-haiku-5-5 --out runs/oracle500-haiku

node bench/longmemeval/report.mjs runs/s500-haiku/results.jsonl runs/s50-full-haiku/results.jsonl
node bench/longmemeval/chart.mjs      # redraws chart.svg from results/
```

Results are appended to `results.jsonl`, one line per question. Rerunning the same command retries only the questions that are missing. `--seed` changes the sample (default 1), `--judge-model` the judge, and `--concurrency` the number of questions in flight (default 3).

### Comparing anonymized session IDs against the published S500 run

The published auto-mode runs used the dataset's session names. These can identify evidence sessions (`answer_`) and abstention cases (`_abs`). The runner now stores a neutral per-question alias such as `S000001` for each distinct session, including distractors. The initial ledger and follow-up tools see the same aliases. Gold session labels remain available to the retrieval evaluator.

For a paired comparison with `results/s500-ledger-guide-rerun-haiku-5-5.jsonl` (460/500 correct), run the same 500 questions with the same reader, judge, guide and 16k budget. Use a separate output directory. Each new answer records `session_id_scheme: anonymous-v1`.

```sh
node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s500-ledger-guide-anonymous-v1-haiku-5-5 --mode auto --auto-budget 16000 --guide --n 500 --model claude-haiku-5-5 --judge-model claude-sonnet-5-5
```

### Paired Codex evaluation

`codex-paired.mjs` independently generates and judges two answers for each question: one with dataset session names and one with neutral aliases. Both use the same Codex model, reasoning effort, 16k ledger, answer instructions and two optional memory tools (`context_recall` and `context_read`). Each answer and judgment runs in a fresh, ephemeral CLI session. The judge receives the official question-specific rubric, reference answer and candidate answer. Original session IDs cited in a candidate answer are converted to the same aliases the anonymous reader sees. Stored hypotheses retain the reader's original text.

```sh
node bench/longmemeval/codex-paired.mjs --data longmemeval_s_cleaned.json --out runs/codex-paired-s500-sol-low --model gpt-6.2-sol --effort low --n 500 --concurrency 12
node bench/longmemeval/codex-paired-report.mjs runs/codex-paired-s500-sol-low
```

This requires an authenticated Codex CLI supporting `exec --ephemeral --ignore-user-config`. On Windows, `ALC_BENCH_CODEX_BIN` can point to the native executable. Rerunning the first command in the same output directory resumes unanswered questions and pending judgments. The report verifies both arms against the published S500 question IDs, questions and gold answers. It reports paired changes and the exact two-sided McNemar test after all 500 pairs are complete.

On 2026-12-07, Codex CLI 0.174.0 completed all 500 pairs. Accuracy was **470/500 (94.0%) with dataset IDs** and **468/500 (93.6%) with aliases**. Five judgments changed from wrong to right and seven from right to wrong (exact paired p = 0.7744). Error rates were 6.0% and 6.4%. Changing the header length also changed which turns fit in the initial ledger for 106 questions. [Dataset-ID results](results/codex-s500-sol-low/raw/results.jsonl) · [Alias results](results/codex-s500-sol-low/anonymous/results.jsonl) · [Run settings](results/codex-s500-sol-low/manifest.json)

For a reader-instruction experiment, pass `--compare-guide <text-file>` and a new `--out`. Both readers then receive anonymous session IDs. The `baseline` arm uses the original prompt and the `candidate` arm appends the text file. `--ids` selects the same questions for both arms. The [common-error review](../../docs/codex-common-errors.ko.md) records the selected questions, instructions and paired results for two exploratory runs.

## v0.9.7 rerun (2026-12-17)

Every configuration below was run again on v0.9.7 with Haiku 5.5 answering and Sonnet 5.5 judging, sessions under neutral aliases (`session_id_scheme: anonymous-v1`), several runs where it was affordable. Files are in [results/v0.9.7/](results/v0.9.7/), one line per question with the question, gold answer, model answer and verdict.

| File in `results/v0.9.7/` | Configuration | Questions | Accuracy |
|---|---|---|---|
| `s500-ledger16k-guide-r1..r3-haiku-5-5.jsonl` | auto, 16k ledger, answer rules | S, 500 × 3 | 91.4%, 90.6%, 90.8% |
| `s500-ledger8k-guide-r1..r3-haiku-5-5.jsonl` | auto, 8k ledger, answer rules | S, 500 × 3 | 90.6%, 90.0%, 89.2% |
| `s500-hook8k-guide-r1..r2-haiku-5-5.jsonl` | `--hook`: the ledger printed by the shipped `alc auto-recall` command with its defaults (focus ledger, `--budget 8000`, 9,500-character cap) | S, 500 × 2 | 78.4%, 77.4% |
| `s500-full-guide-r1..r2-haiku-5-5.jsonl` | full history, answer rules | S, 500 × 2 | 92.6%, 92.4% |
| `s500-later-w10-b8000-r1..r2-haiku-5-5.jsonl` | `later --later-budget 8000` | S, 500 × 2 | 87.2%, 85.2% |
| `s100-ledger16k-guide-sonnet-5-5.jsonl` | auto, 16k, answer rules, Sonnet 5.5 answering | S, 100 | 97.0% |
| `m100-ledger16k-guide-haiku-5-5.jsonl` | auto, 16k, answer rules | M, 100 | 84.0% |
| `m100-ledger32k-guide-haiku-5-5.jsonl` | auto, 32k, answer rules | M, 100 | 86.0% |
| `swap-s500-alc-r1..r2-haiku-5-5.jsonl` | swap, this repository, 16k ledger | S, 500 × 2 | 89.2%, 90.8% |
| `swap-s500-hindsight-r1..r2-haiku-5-5.jsonl` | swap, Hindsight's AMB context | S, 500 × 2 | 89.6%, 91.0% |
| `swap-s500-hybrid-search-r1-haiku-5-5.jsonl` | swap, hybrid-search AMB context | S, 500 | 73.0% |
| `retrieval-s.jsonl`, `retrieval-m.jsonl` | `retrieval.mjs --types --out`, no LLM | S 470, M 470 | see below |
| `gpt-s500-ledger16k-guide-r1..r2-gpt-6-2-sol-low.jsonl` | `--reader codex`: GPT `gpt-6.2-sol` (effort low, Codex CLI 0.178.0) answering, 16k, Sonnet judge | S, 500 × 2 | 91.4%, 91.0% |
| `gpt-s500-ledger8k-guide-r1..r2-gpt-6-2-sol-low.jsonl` | same, 8k | S, 500 × 2 | 91.2%, 91.2% (455/499) |
| `gpt-s500-full-guide-r1..r2-gpt-6-2-sol-low.jsonl` | same, full history | S, 500 × 2 | 93.4%, 88.6% |
| `gpt-swap-s500-alc-r1-…`, `gpt-swap-s500-hindsight-r1-…` | swap with `--reader codex` | S, 500 | 88.0%, 88.2% |
| `gpt-swap-s287-hybrid-search-partial-…` | swap, hybrid-search, stopped at 287 questions (provider capacity errors) | S, 287 | 69.3% |

```sh
# GPT through the Codex CLI answering, Claude Sonnet judging (needs a logged-in Codex CLI; on Windows ALC_BENCH_CODEX_BIN can point to codex.exe)
node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/gpt-s500-16k --mode auto --auto-budget 16000 --guide --n 500 --reader codex --model gpt-6.2-sol --codex-effort low --judge-model claude-sonnet-5-5
node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory alc --name alc --out runs/gpt-swap-alc --reader codex --model gpt-6.2-sol

# the shipped hook path (what Claude Code receives from the UserPromptSubmit hook)
node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s500-hook8k --mode auto --hook --auto-budget 8000 --guide --n 500 --model claude-haiku-5-5
```

- **Noise.** Two runs of the same configuration differed on 24 to 35 questions, and no two such runs differed significantly (exact McNemar p ≥ 0.50). 16k against 8k: p = 0.09 to 1.0 over the nine pairings.
- **Full history.** Run 1 was ahead of each 16k run by 6, 10 and 9 questions net (19/13, 22/12, 20/11 right only on one side; p = 0.38, 0.12, 0.15), run 2 by 5, 9 and 8 (p = 0.51, 0.20, 0.24), at 168.5k median input tokens against 32.6k.
- **The hook path.** `alc auto-recall` caps its output at 9,500 characters because Claude Code moves longer hook output to a file. For this data that is about 2,300 tokens (median 8,737 characters). Every evidence turn was shown for 308 of 470 answerable questions (16k: 461), and accuracy on those was 95.5–95.8%; on the other 162 it was 41–43%. The model called a tool on 198 to 201 questions. Multi-session fell to 56–57%.
- **Retrieval, no LLM.** S: session R@5/10/20 85.3/90.9/95.7%, evidence complete 85.7/94.0/98.1% at 4k/8k/16k, recall 9.3 ms per query. M: R@5/10/20 71.1/80.9/85.5%, evidence complete 83.4/88.3/93.2% at 8k/16k/32k, recall 43.8 ms per query. These timings were taken while other runs shared the machine; quiet timings are in [../perf/README.md](../perf/README.md).
- **Not finished.** An M 100-question run at 8k was stopped by the runner's time limit and is not reported.
- **GPT.** Codex read `~/.codex/AGENTS.md` on the test machine, which asks for Korean replies, so GPT answered in Korean. The two full-history GPT runs differed significantly (93.4% vs 88.6%, 35 vs 11, p = 0.001); the second ran during "model is at capacity" errors with twice the median answer time. Codex has no turn limit and counts input tokens differently, so its token counts are not compared.
- **Swap pairs.** This repository against Hindsight, all four pairings: 19/21, 15/24, 23/17, 16/17 (p = 0.88, 0.20, 0.43, 1.0). Against hybrid-search: 97/16 and 100/11.

## v0.9.9: where the evidence is lost, and the hook path (2026-12-17)

[evidence-loss.mjs](evidence-loss.mjs) traces every evidence turn (`has_answer`) of the 470 answerable S questions through the attached ledger, without an LLM. A question takes the first stage that any of its evidence turns hits:

- **a** the evidence session is not among the recall candidates;
- **a2** the session is a candidate but the evidence turn is neither a hit nor printed (focus ledger only; the session ledger prints every user turn of a candidate session);
- **b** the turn (or its session) is a candidate but its line is not in the output;
- **c** the line is printed but the gold answer, found verbatim in the full turn, is cut away (testable only when the gold answer is a verbatim phrase of 4+ characters);
- **ok** none of these. A wrong answer at **ok** is (d): the evidence was shown and the model was wrong.

The ledgers are rebuilt with the code of each version; the `complete` flag matched the `auto_complete` field of every published run line (0 mismatches). Per-question rows: [evidence-loss-v0.9.7.jsonl](results/v0.9.9/evidence-loss-v0.9.7.jsonl), [evidence-loss-v0.9.9-hook.jsonl](results/v0.9.9/evidence-loss-v0.9.9-hook.jsonl).

| 470 answerable questions | a | a2 | b | c | ok | every evidence turn printed |
|---|---|---|---|---|---|---|
| 16k ledger (v0.9.7) | 6 | | 3 | 2 | 459 | 461 |
| 8k ledger (v0.9.7) | 6 | | 22 | 2 | 440 | 442 |
| hook, 9,500 characters (v0.9.7) | 6 | 29 | 127 | 3 | 305 | 308 |
| hook, 9,500 characters (v0.9.9) | 6 | 25 | 59 | 3 | 377 | 380 |

Wrong answers to answerable questions, by stage:

| Run | Wrong | a | a2 | b | c | (d) shown, model wrong |
|---|---|---|---|---|---|---|
| 16k r1 / r2 / r3 (v0.9.7) | 41 / 45 / 44 | 4 / 4 / 4 | | 2 / 1 / 2 | 0 | 35 / 40 / 38 |
| 8k r1 / r2 / r3 (v0.9.7) | 43 / 48 / 52 | 4 / 5 / 5 | | 12 / 14 / 13 | 0 | 27 / 29 / 34 |
| hook r1 / r2 (v0.9.7) | 106 / 109 | 4 / 5 | 20 / 22 | 69 / 68 | 1 / 1 | 12 / 13 |
| hook r1 / r2 (v0.9.9) | 77 / 72 | 4 / 5 | 20 / 16 | 35 / 34 | 0 / 0 | 18 / 17 |

- With a full ledger most wrong answers are (d): the evidence was printed. On the hook path, 64% of the v0.9.7 wrong answers (137 of 215) were (b): retrieved but cut by the 9,500-character cap. Multi-session and temporal questions made up most of them (67 and 44 of the 137 (b) answers over both runs).
- In the v0.9.7 hook output most of the space went to agent replies: the focus ledger printed up to 1,500 characters per matched agent reply (3,600 for the top hit), the agent reply after each matched user turn, and sometimes the same passage twice when two matched passages of one message overlapped. 94% of the evidence turns are user turns.

Variants of the hook output, measured the same way (every evidence turn printed, of 470; one run each, no LLM):

| Hook output | Printed |
|---|---|
| v0.9.7 (focus ledger) | 308 |
| session ledger in the hook (`--ledger session`) | 285 |
| hits ledger in the hook (`--ledger hits`) | 298 |
| focus, overlapping passage excerpts printed once | 322 |
| + agent excerpts × 0.4 | 372 |
| + agent excerpts × 0.4, sessions capped at 30% of the budget | 359 |
| + agent excerpts × 0.4, sessions capped at 40% | 375 |
| + agent excerpts × 0.4, user excerpts × 0.7 | 373 |
| + agent excerpts × 0.4, no agent reply after a matched user turn | 380 |
| **+ agent excerpts × 0.3 (shipped in v0.9.9)** | **380** |
| + agent excerpts × 0.25, no agent reply after a matched user turn | 392 |

v0.9.9 ships the overlap fix for every focus ledger, and the × 0.3 agent width (at least 150 characters) only when the hook output would exceed its character cap. The agent reply after a matched user turn is kept: it pairs a request with its result in coding sessions, which this benchmark does not measure.

Answer accuracy with the shipped hook command, same settings as the v0.9.7 hook runs (`--mode auto --hook --auto-budget 8000 --guide`, Haiku 5.5, Sonnet 5.5 judge, all 500 questions, two runs):

| LongMemEval-S, Haiku 5.5, hook command | v0.9.7 r1 / r2 | v0.9.9 r1 / r2 |
|---|---|---|
| **Accuracy** | 78.4 / 77.4% | **84.0 / 85.2%** |
| single-session-user | 90.6–93.8% | 93.8–95.3% |
| single-session-assistant | 96.4–100% | 100% |
| single-session-preference | 60.0% | 60.0–63.3% |
| multi-session | 56.2–57.0% | 67.8% |
| knowledge-update | 91.7–93.1% | 98.6% |
| temporal-reasoning | 74.8–75.6% | 81.9–87.4% |
| abstention | 86.7–93.3% | 90.0–93.3% |
| Every evidence turn printed (of 470) | 308 | 380 |
| Accuracy on those | 95.5–95.8% | 95.3–95.5% |
| Questions where the model called a tool | 198–201 | 149–150 |
| Median characters attached | 8,737 | 8,845 |

- These v0.9.9 and v0.9.7 runs were not all made on the same day; the release was compared again with both versions in one time window: 81.4 / 83.4% against 76.8 / 77.4% ([same day](#v099-against-v097-on-the-same-day-2026-12-21)).
- Paired with the v0.9.7 run of the same number: 40 wrong→right and 12 right→wrong (exact McNemar p = 1.3×10⁻⁴), and 49 and 10 (p = 2.7×10⁻⁷). Files: [r1](results/v0.9.9/s500-hook8k-guide-r1-haiku-5-5.jsonl), [r2](results/v0.9.9/s500-hook8k-guide-r2-haiku-5-5.jsonl).
- Still behind the full 8k ledger (89.2–90.6%). 90 questions still miss evidence; 59 of them at stage (b).
- The variant search and the evaluation used the same 470 questions, so the gain over v0.9.7 may be slightly optimistic for other data.

```sh
node bench/longmemeval/evidence-loss.mjs --data longmemeval_s_cleaned.json --out evidence.jsonl --cache banks   # 16k, 8k and hook; --conditions hook for the hook only
node bench/longmemeval/evidence-loss.mjs --summary evidence.jsonl --results hook=runs/s500-hook8k/results.jsonl
```

## v0.9.9 preference questions and a third hook run (2026-12-18)

Why single-session preference stays the weakest type, and a pre-registered answer-rule change that was not adopted: [advice-rule-preregistration.md](advice-rule-preregistration.md). [preference-loss.mjs](preference-loss.mjs) traces the evidence turns of the 30 preference questions through the hook output (no LLM).

- With the 16k ledger, all 29 wrong preference answers (three v0.9.7 runs) had their evidence printed. On the hook path, 12 of the 23 wrong answers (two v0.9.9 runs) did not: the evidence session ranked 1st to 21st among 33–41 candidates for general questions ("Any tips?"), and the 9,500-character cap printed 3–4 sessions.
- `--advice-rule` (always give concrete suggestions even when the named trip or event is not in memory; build them on related preferences): preference 61.7% → 66.7% over two runs (p = 0.63), all 500 questions 84.0 / 85.2% → 81.8 / 80.6%. Not adopted.
- **A third run of the unchanged hook command, one day later, scored 80.6%** (r3, [file](results/v0.9.9/s500-hook8k-guide-r3-haiku-5-5.jsonl)), with the same hook output as r1 and r2 (15 wrong→right and 32 right→wrong against r1, p = 0.019). Run-to-run and day-to-day variation of the answer and judge models reaches 3–5 points on this path; compare runs made on the same day.

## v0.9.9 against v0.9.7 on the same day (2026-12-21)

The hook-path comparison above paired v0.9.9 runs of 2026-12-17 with v0.9.7 runs of the same day, but a third run of the
unchanged v0.9.9 command one day later scored 80.6% (p = 0.019 against r1). So the release was measured again with both
versions in the same time window: four runs started together (11:59–13:50), two with the v0.9.7 code and two with the
release code (v0.9.9, including the English tool definitions), the same command and models as above
(`--mode auto --hook --auto-budget 8000 --guide`, Haiku 5.5 answering, Sonnet 5.5 judging, all 500 questions,
concurrency 2 each). The v0.9.7 arm ran the current `run.mjs` on the v0.9.7 `bin/` and `src/` (its hook and its MCP
server). Two v0.9.7 questions failed on the first pass (CLI error) and were run again right after, the same day.

| LongMemEval-S, Haiku 5.5, hook command | v0.9.7 r1 / r2 | v0.9.9 r1 / r2 |
|---|---|---|
| **Accuracy** | 76.8 / 77.4% | **81.4 / 83.4%** |
| abstention | 91.7% | 93.3% |
| knowledge-update | 86.8% | 94.4% |
| multi-session | 59.9% | 64.0% |
| single-session-assistant | 99.1% | 100% |
| single-session-preference | 60.0% | 65.0% |
| single-session-user | 89.1% | 91.4% |
| temporal-reasoning | 72.8% | 82.3% |
| Questions where the model called a tool | 206 / 197 | 138 / 135 |
| Median characters attached | 8,737 | 8,845 |

Per type: both runs pooled.

- **Paired by run** (exact McNemar): r1 56 wrong→right and 33 right→wrong (p = 0.019), r2 55 and 25 (p = 0.0011).
  Run to run within a version: v0.9.7 35 vs 32 (p = 0.81), v0.9.9 31 vs 21 (p = 0.21).
- **Day-to-day variation.** The same v0.9.9 hook output scored 84.0 / 85.2% on 2026-12-17, 80.6% on 2026-12-18 and
  81.4 / 83.4% here; v0.9.7 scored 78.4 / 77.4% on 2026-12-17 and 76.8 / 77.4% here. Answer and judge models vary by
  3–5 points between days on this path, so only runs of the same day are compared.
- The v0.9.9 arm also differs from v0.9.7 in its English tool definitions (PR #46), so this measures the release as a
  whole on the hook path.

Files: [same-day-2026-12-21/](results/v0.9.9/same-day-2026-12-21/).

```sh
git archive v0.9.7 bin src package.json | tar -x -C <v097>; git archive HEAD bench | tar -x -C <v097>
(cd <v097> && node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --mode auto --hook --auto-budget 8000 --guide --n 500 --model claude-haiku-5-5 --judge-model claude-sonnet-5-5 --concurrency 2 --out <a1>)
node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --mode auto --hook --auto-budget 8000 --guide --n 500 --model claude-haiku-5-5 --judge-model claude-sonnet-5-5 --concurrency 2 --out <b1>
node bench/longmemeval/same-day-report.mjs --a <a1>/results.jsonl,<a2>/results.jsonl --b <b1>/results.jsonl,<b2>/results.jsonl --label-a v0.9.7 --label-b v0.9.9
```

## Published runs

All runs: judge `claude-sonnet-5-5`, one run per question, 2026-12-04. Samples smaller than 500 are the seed-1 stratified sample.

| File in `results/` | Configuration | Answer model | Questions | Accuracy |
|---|---|---|---|---|
| [s500-ledger-guide-haiku-5-5.jsonl](results/s500-ledger-guide-haiku-5-5.jsonl) | **auto, 16k ledger, answer rules** | Haiku 5.5 | S, 500 | **92.6%** |
| [s500-ledger-guide-rerun-haiku-5-5.jsonl](results/s500-ledger-guide-rerun-haiku-5-5.jsonl) | same, current code (2026-12-07) | Haiku 5.5 | S, 500 | 92.0% |
| [s500-ledger4k-guide-anon-r1-haiku-5-5.jsonl](results/s500-ledger4k-guide-anon-r1-haiku-5-5.jsonl) | auto, **4k** ledger, answer rules, neutral session names (2026-12-07) | Haiku 5.5 | S, 500 | 88.0% |
| [s500-ledger4k-guide-anon-r2-haiku-5-5.jsonl](results/s500-ledger4k-guide-anon-r2-haiku-5-5.jsonl) | same, second run | Haiku 5.5 | S, 500 | 89.2% |
| [s500-later-w10-b2000-haiku-5-5.jsonl](results/s500-later-w10-b2000-haiku-5-5.jsonl) | `later`: the question as a later prompt of a session (0.5.0 defaults: ledger at 2k only when weight ≥ 10, else the one-line reminder), answer rules, 2026-12-08 | Haiku 5.5 | S, 500 | 74.0% |
| [s500-ledger2k-guide-haiku-5-5.jsonl](results/s500-ledger2k-guide-haiku-5-5.jsonl) | auto, **2k** ledger on every question, answer rules, 2026-12-08 (control for `later`) | Haiku 5.5 | S, 500 | 74.4% |
| [s500-later-w10-b8000-haiku-5-5.jsonl](results/s500-later-w10-b8000-haiku-5-5.jsonl) | `later --later-budget 8000` (0.6.0 defaults), answer rules, 2026-12-08 | Haiku 5.5 | S, 500 | 85.8% |
| [s50-ledger-guide-sonnet-5-5.jsonl](results/s50-ledger-guide-sonnet-5-5.jsonl) | **auto, 16k ledger, answer rules** | Sonnet 5.5 | S, 50 | **94.0%** |
| [s50-full-haiku-5-5.jsonl](results/s50-full-haiku-5-5.jsonl) | full history, no rules | Haiku 5.5 | S, 50 | 92.0% |
| [s50-full-sonnet-5-5.jsonl](results/s50-full-sonnet-5-5.jsonl) | full history, no rules | Sonnet 5.5 | S, 50 | 94.0% |
| [oracle500-haiku-5-5.jsonl](results/oracle500-haiku-5-5.jsonl) | answer sessions only, no rules | Haiku 5.5 | oracle, 500 | 91.4% |
| [oracle500-guide-haiku-5-5.jsonl](results/oracle500-guide-haiku-5-5.jsonl) | answer sessions only, answer rules | Haiku 5.5 | oracle, 500 | 94.8% |
| [oracle50-sonnet-5-5.jsonl](results/oracle50-sonnet-5-5.jsonl) | answer sessions only, no rules | Sonnet 5.5 | oracle, 50 | 96.0% |
| [m100-ledger16k-guide-haiku-5-5.jsonl](results/m100-ledger16k-guide-haiku-5-5.jsonl) | auto, 16k ledger, answer rules | Haiku 5.5 | M, 100 | 82.0% |
| [m100-ledger32k-guide-haiku-5-5.jsonl](results/m100-ledger32k-guide-haiku-5-5.jsonl) | auto, 32k ledger, answer rules | Haiku 5.5 | M, 100 | 87.0% |

Every line holds the question, the gold answer, the model's full answer, the verdict, tokens, turns, latency, store time, and cost, so each score can be checked by hand. Runs from 2026-12-07 on also record `auto_complete` (was every evidence turn printed in the attached ledger, the same test as *evidence complete* below) and `declined` (for a wrong answer to an answerable question, did the model decline or commit to a wrong claim; the judge model is asked once more with the prompt in [judge.mjs](judge.mjs), which is not part of LongMemEval).

### The 4k ledger (2026-12-07)

4,000 tokens was the hook default before 0.7.0 (now 8,000). Same configuration as the 16k runs except the budget, two runs. The 16k column counts evidence with the current code, so it differs by one question from the table under *Retrieval metrics* ([#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)).

| LongMemEval-S, 500 questions, Haiku 5.5 | 4k, run 1 | 4k, run 2 | 16k (two runs) |
|---|---|---|---|
| **Accuracy** | **88.0%** (440/500) | **89.2%** (446/500) | 92.6% / 92.0% |
| multi-session | 76.9% (93/121) | 78.5% (95/121) | 85.1% / 86.8% |
| temporal-reasoning | 85.8% (109/127) | 89.8% (114/127) | 92.1% / 91.3% |
| single-session-preference | 70.0% (21/30) | 80.0% (24/30) | 86.7% / 76.7% |
| Ledger showed every evidence turn (470 answerable) | 403 | 403 | 461 / 461 |
| Accuracy on those | 94.3% (380/403) | 95.8% (386/403) | 94.1% (434/461) / 93.1% (429/461) |
| Accuracy on the rest | 47.8% (32/67) | 49.3% (33/67) | 2 of 9 / 3 of 9 |
| Wrong answers to answerable questions | 58 | 51 | 34 / 38 |
| of which the model committed to a wrong answer | 39 | 32 | |
| of which it declined ("I don't know") | 19 | 19 | |
| Questions where the model called a memory tool | 149 (76.5% right) | 161 (77.0% right) | 67 / 57 |
| Median input tokens per question | 15.7k | 15.7k | 31.5k |

- **At 4k the budget is the main source of errors; at 16k it is reading.** 35 and 34 of the wrong answers to answerable questions had evidence missing from the ledger (16k: 7 and 6). When all the evidence was shown, accuracy was the same as at 16k.
- When evidence was missing, the model called a tool for 73% and 76% of those questions and got 49% and 53% of them right (38% and 44% without a tool call).
- Paired with the 16k runs on the same 500 questions: 26 to 30 questions were right only at 16k and 7 to 12 only at 4k (exact McNemar p from 0.0002 to 0.034 over the four pairings).
- **The 4k runs stored every session under a neutral per-question alias** (`session_id_scheme: anonymous-v1`, see *Comparing anonymized session IDs* above). The 16k Haiku runs used the dataset's session names, so the gap above mixes the budget with the names. With another reader at 16k the names made no measurable difference (94.0% and 93.6%, p = 0.77, *Paired Codex evaluation* above). A 16k Haiku run with aliases has not been made.

### Development runs (`results/dev/`)

These came from earlier builds of the code. They are kept to show where the score came from; the current code will not reproduce them exactly.

| File | Build | Answer model | Questions | Accuracy |
|---|---|---|---|---|
| [s50-v01-haiku-5-5.jsonl](results/dev/s50-v01-haiku-5-5.jsonl) | v0.1: `alc` mode, word-count scoring, 140-character snippets | Haiku 5.5 | S, 50 | 68.0% |
| [s50-v01-sonnet-5-5.jsonl](results/dev/s50-v01-sonnet-5-5.jsonl) | v0.1, same | Sonnet 5.5 | S, 50 | 84.0% |
| [s500-excerpts-haiku-5-5.jsonl](results/dev/s500-excerpts-haiku-5-5.jsonl) | ranked search + auto-recall, hits shown as excerpts | Haiku 5.5 | S, 500 | 84.2% |
| [s500-ledger-haiku-5-5.jsonl](results/dev/s500-ledger-haiku-5-5.jsonl) | first build of the ledger, 16k, no rules | Haiku 5.5 | S, 500 | 90.0% |

## Later prompts in a session (`--mode later`, 0.5.0)

Each LongMemEval question is the first prompt of its session, so 0.5.0 auto-recall treats it exactly as before (full ledger). `--mode later` measures the other case: the question arrives as a later prompt of a session, where 0.5.0 attaches a 2,000-token ledger only when the best weight is at least 10, and otherwise only the one-line reminder (the model keeps `context_recall` / `context_read`). Same sample, answer model, rules and judge as the 92.6% run.

| | Questions | As is: every prompt, 16k ledger | Control: every prompt, 2k ledger | To be: later prompt, 0.5.0 defaults |
|---|---|---|---|---|
| All | 500 | **92.6%** | 74.4% | **74.0%** |
| Weight ≥ 10 (to be: 2k ledger attached) | 389 (77.8%) | 93.8% | 75.6% | 74.8% |
| Weight < 10 (to be: reminder only) | 111 (22.2%) | 88.3% | 70.3% | 71.2% |
| single-session-user | 70 | 97.1% | 90.0% | 90.0% |
| multi-session | 133 | 85.7% | 63.2% | 60.2% |
| single-session-preference | 30 | 86.7% | 46.7% | 46.7% |
| temporal-reasoning | 133 | 91.7% | 72.2% | 72.2% |
| knowledge-update | 78 | 98.7% | 83.3% | 84.6% |
| single-session-assistant | 56 | 100.0% | 89.3% | 91.1% |

- Median attached context: 1,904 tokens (to be) vs 15,437 (as is).
- Paired on the same questions: 6 right only in to-be, 99 right only in as-is (McNemar p < 0.001).
- The control isolates the cause. 2k on every question vs 16k: 9 vs 100 right only in one (p < 0.001). To be vs the 2k control: 33 vs 35 (p = 0.90); on the weak matches, the reminder alone did as well as a 2k ledger (11 vs 10). So the whole drop comes from the 2k budget; the weight gate and the reminder cost nothing measurable.
- The model searched by itself in 217 of the 389 attached cases (64.1% right when it did) and in all 111 reminder cases (71.2% right). The reminder gets it to search, but its own searches do not recover what a 16k ledger gives.
- Answer cost $0.97, judge cost $9.40 (control: $0.62, $9.42).

With `--later-budget 8000` (0.6.0 defaults) the run scores **85.8%**: 92.0% on the 389 gated questions (16k: 93.8%) and 64.0% on the 111 reminder-only questions. All runs side by side: [../session-recall/README.md](../session-recall/README.md).

What this says: when a later prompt needs past context that is not in the conversation, the 2k budget loses about 18 points against 16k, and the gate and reminder add no loss of their own. It does not say how often that happens in real sessions: [docs/migration-from-hindsight.md](../../docs/migration-from-hindsight.md) measures that (about 1.6% of later prompts were judged to need it). Raise `recall.laterBudget` to trade context for accuracy on those prompts.

## Same reader, different memory

[swap.mjs](swap.mjs) compares memory systems with everything but the memory held fixed. The [Agent Memory Benchmark](https://github.com/vectorize-io/agent-memory-benchmark) (AMB) publishes one result file per system and dataset (`outputs/longmemeval/<system>/rag/s.json.gz`) holding, for every question, the context that system retrieved. For each question:

1. **Context.** `--memory alc` stores every turn as a raw event (no LLM) and renders the auto-recall ledger (`--budget`, default 16000). `--memory <AMB file>` takes that system's stored `context`. Both are formatted as AMB's rag mode does (`## Memory N`).
2. **Prompt.** AMB's LongMemEval answer prompt, copied verbatim, with AMB's `{reasoning, answer}` schema. The question date comes from a reference AMB run (`--reference`) for every memory, so all prompts differ only in the context. AMB's published runs carry the date as midnight UTC; the ledger is computed against that same instant.
3. **Answer and judge.** `--model` answers (one call, structured output). The `answer` field is scored by the official LongMemEval prompts in [judge.mjs](judge.mjs) with `--judge-model`.

```bash
node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory alc --name alc --out runs/swap-alc
node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory hindsight-s.json.gz --name hindsight --out runs/swap-hindsight
node bench/longmemeval/swap.mjs --data longmemeval_s_cleaned.json --reference hindsight-s.json.gz --memory hybrid-search-s.json.gz --name hybrid-search --out runs/swap-hybrid
node bench/longmemeval/swap-report.mjs runs/swap-alc/results.jsonl runs/swap-hindsight/results.jsonl runs/swap-hybrid/results.jsonl
```

[swap-report.mjs](swap-report.mjs) prints accuracy by question type, context size, and an exact McNemar test on the questions only one of two runs got right.

Published runs, 2026-12-07: answer model `claude-haiku-5-5`, judge `claude-sonnet-5-5`, all 500 LongMemEval-S questions, AMB result files as of that date.

| File in `results/` | Memory | Accuracy | Mean context tokens |
|---|---|---|---|
| [swap-s500-alc-haiku-5-5.jsonl](results/swap-s500-alc-haiku-5-5.jsonl) | this repository, 16k ledger, current code | 89.2% | 12,714 |
| [swap-s500-alc-0.2.0-haiku-5-5.jsonl](results/swap-s500-alc-0.2.0-haiku-5-5.jsonl) | this repository, 16k ledger, 0.2.0 | 88.2% | 12,618 |
| [swap-s500-hindsight-haiku-5-5.jsonl](results/swap-s500-hindsight-haiku-5-5.jsonl) | Hindsight (AMB run, published 94.6% with Gemini 3.1 Pro) | 90.6% | 46,399 |
| [swap-s500-hybrid-search-haiku-5-5.jsonl](results/swap-s500-hybrid-search-haiku-5-5.jsonl) | hybrid-search (AMB run, published 74.0% with Gemini 3.1 Pro) | 74.6% | 25,979 |

Paired, current code: Hindsight alone right 24, this repository alone right 17 (p = 0.35); hybrid-search alone right 26, this repository alone right 99 (p = 3.2 × 10⁻¹¹). With the 0.2.0 ledger the counts were 31 vs 19 (p = 0.12) and 30 vs 98 (p = 1.3 × 10⁻⁹). Current code against 0.2.0: 15 vs 10 (p = 0.42).

Retries. A question whose answer call ended without a structured answer, or whose judge did not start with yes or no, was rerun with the same command. That happened to 13, 1 and 2 answer calls (this repository with 0.2.0, Hindsight, hybrid-search) and to 9 questions with the current code; each succeeded on rerun and to a few judge calls in all three. The result files hold the run that completed.

Not the same as the original runs. In Hindsight's own AMB run, Gemini read the JSON of Hindsight's recall response (`json.dumps(raw)`); this run uses the `context` string AMB stored, the same facts in a different layout. Context tokens are characters / 4 for every memory, as AMB counts them.

### Ledger `focus` on LongMemEval (pre-registered, 2026-12-07)

`--ledger focus` (passage index, schema 3) was designed on a different dataset: 69 questions about real coding-agent sessions, where it raised accuracy with paired significance in both runs. This check asks whether it carries over to LongMemEval, which played no part in its design. The hypothesis, conditions, metric and decision rule were written down before any run: two runs per condition, and a difference counts only if the exact McNemar test gives p < 0.05 in both runs, in the same direction. No constant was changed after seeing these results.

Setup: `swap.mjs`, all 500 questions of S, 16k budget, answer `claude-haiku-5-5`, judge `claude-sonnet-5-5`, two independent runs per condition.

| Run | `session` (default) | `focus` | Only `session` right | Only `focus` right | p | `focus` − `session`, 95% CI |
|---|---|---|---|---|---|---|
| r1 | 90.6% | 89.2% | 19 | 12 | 0.28 | −1.4 pp (−3.6 to +0.8) |
| r2 | 90.4% | 90.0% | 19 | 17 | 0.87 | −0.4 pp (−2.8 to +2.0) |

Result: **no difference** under the pre-registered rule. `focus` is not better on general chat memory. These runs also do not show that the two are equivalent: a loss of up to about 3.6 points is not ruled out. Free metric: evidence complete @16k was 98.1% for `session` and 94.7% for `focus`. The biggest drop was multi-session (96.7% → 88.4%), where `focus` shows the matched passage instead of every turn. In the first run, multi-session accuracy was 81.8% vs 77.7%; in the second it was 84.3% vs 81.0%. That is why `focus` stays an option for coding-agent histories (tool lines, long repeated prompts) and `session` stays the default.

Files: `results/swap-s500-alc-r1|r2-haiku-5-5.jsonl` (`session`), `results/swap-s500-focus-r1|r2-haiku-5-5.jsonl`.

## Retrieval metrics (no LLM)

The question text is the query. All 470 answerable questions of each set.

| | Session R@5 | R@10 | R@20 | Evidence complete @4k | @8k | @16k | @32k |
|---|---|---|---|---|---|---|---|
| S | 85.1% | 90.9% | 95.7% | 86.6% | 94.3% | 97.9% | |
| M | 71.3% | 80.9% | 85.5% | 71.7% | 83.6% | 88.5% | 93.4% |

*Session R@k*: every answer session ranks among the top k sessions. *Evidence complete @B*: every answer turn is printed in the recall output at a budget of B tokens. On M at 16k, by type: single-session-user 96.9%, single-session-assistant 94.6%, knowledge-update 98.6%, temporal-reasoning 86.6%, single-session-preference 83.3%, multi-session 78.5%.

Evidence completeness predicts accuracy. In the final 500-question Haiku run:

| 470 answerable questions | Questions | Correct |
|---|---|---|
| Every answer turn was in the ledger | 460 | 94.1% |
| At least one was missing | 10 | 30.0% |

## Ideas measured and not adopted

Simulated without an LLM on the 470 answerable S questions (2026-12-07, [#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)). The number is evidence completeness; the baseline is 85.7 / 94.0 / 98.1 at 4k / 8k / 16k. The simulation code is not in the repository.

| Idea | 4k | 8k | 16k | Result |
|---|---|---|---|---|
| Context keywords by rule: search again with the 3 most common topic words of the top 10 hits and merge | 86.0 | 94.9 | 97.7 | no effect |
| Same with 6 words | 84.7 | 95.1 | 98.5 | no effect |
| Two-tier ledger: the top 3 sessions in full, the 2 best turns of every other session | 84.7 | 87.0 | 87.0 | worse |
| `hits` ledger | 86.4 | 93.4 | 96.0 | no difference |
| `focus` ledger | 66.0 | 89.1 | 94.7 | worse (built for coding history) |
| Adaptive budget: 4k, raised to 8k when a sufficiency signal fires | 91.7% at a mean of 5.2k tokens | | | +1 point over a fixed budget of the same size; the signal is weak |

**A rule-based check of a draft answer** ([#14](https://github.com/kimseungdae/agent-longterm-context/issues/14)) was tested on the 1,000 stored 16k answers before building it. The check flagged an answer when a session it did not lean on matched the question as well as the sessions it did, or when a later session covered the same question words. Constants were chosen on half of the questions and judged once on the other half (221 questions, 442 answers). It flagged 56.5% of the wrong answers (13/23) and 32.7% of the right ones (137/419), a ratio of 1.73; the pre-registered bar was a ratio of 2 with at most 30% of right answers flagged. Within a question type the two rates were about equal (multi-session: 58.3% and 51.1%), so the check followed the question type, not the error. The tool was not built.

## How to read these numbers

- **The rules were tuned on this benchmark.** The ledger and the answer rules were designed after reading wrong answers from 500-question runs, so the final run is not a held-out test. The seed-2 sample was used for development checks.
- **Run-to-run noise is real.** 17 wrong Sonnet answers were rerun with the same prompt, and 12 came out right. Paired differences of a few questions on a 50- or 100-question sample are not evidence.
- **Rewording the rules did not help.** Two later rewordings scored lower on paired subsets and were dropped (one of them hurt counting questions: 93.4% → 89.7% on 136 questions). A higher reasoning effort (`--effort high`), tried on 266 answer-sessions-only questions of the harder types, gave +5 / −2, which is not significant.
- **Budgets are estimates.** `--auto-budget` counts about 4 ASCII characters as a token. Real input tokens were about 1.4 times the estimate, plus about 10k tokens that the Claude Code CLI adds to every call in every mode.
- **A partial Sonnet run exists.** With an earlier wording of the rules, Sonnet scored 92.3% on 222 of the 500 questions before the run was stopped for cost. Haiku with the final configuration scored 89.6% on the same 222.
