# Changelog

All notable changes to this project. Every benchmark number below comes from a result file in [bench/longmemeval/results/](bench/longmemeval/results/), with the question, the gold answer, the model's answer, and the verdict on every line.

## [Unreleased]

Draft for 0.3.0. The release waits for the fixes tracked in [issue #1](https://github.com/kimseungdae/agent-longterm-context/issues/1); this section will be updated when they land.

### Known limitations

- **Every comparison number in this project was measured with a 16k-token ledger.** The hook example and the advantages list suggest a 4,000-token budget, and accuracy at 4k has not been measured here. An independent same-condition evaluation on real coding-session history ([issue #1](https://github.com/kimseungdae/agent-longterm-context/issues/1)) found the 4k ledger below Hindsight recall at 4k (36.2% vs 44.9%), and the 16k ledger on par with Hindsight recall at 16k (51.5% vs 50.0%). At 4k, older statements of a rule could be answered as if they were still current.
- Planned before 0.3.0 (issue #1): state the budget next to every comparison in the README, prefer the latest statement on the same topic in the ledger and mark superseded ones, and re-measure 4k and 16k on a question set not used for tuning.

### Upgrade notes

- **Schema 3.** Opening a schema 1 or 2 bank adds a passage index (`passages`, `pass_words`, `pass_ko`) and fills it from existing raw events; raw events are not changed. Measured on a 135k-event bank: 8.0 s once, and the bank grows about 25% (367 MB → 462 MB). New events are indexed as they are stored.

### Fixed

- Skip task notifications when logging and recalling auto-recall prompts, and exclude previously stored notifications from recall output without deleting raw history.
- **`since`/`until` now also apply to the session turns the ledger expands** ([#2](https://github.com/kimseungdae/agent-longterm-context/pull/2)). Before, a matched session brought in all its turns, so messages outside the range leaked into the ledger; this affected 7 of 100 questions in a real coding-history sample. Calls without `since`/`until` are unchanged.
- **Long prompts no longer time out the auto-recall hook** ([#5](https://github.com/kimseungdae/agent-longterm-context/pull/5)). Search uses at most the first 32 query terms (`MAX_SEARCH_TERMS`), collects Korean candidates once as ids and reuses them for document frequency, and fetches candidate rows in one query. A 12,601-character prompt on a 135k-event bank: recall 106.7 s → 2.6 s, whole hook 141 s → 2.7 s. Results for 69 real questions (at most 17 terms each) are identical.

### Changed

- **Assistant replies in the ledger.** The highest-ranked non-user hit is shown in full (up to 12,000 characters) when it ranks in the top 3, and an assistant reply at most 1.5 times its excerpt window is shown whole instead of cut. Budget rules are unchanged. In the same-reader comparison, single-session assistant went from 92.9% to 98.2%; overall 88.2% → 89.2%, within noise (p = 0.42). A rerun of the auto-recall configuration with answer rules scored 92.0% (0.2.0: 92.6%; an intermediate build: 90.8%).

### Added

- **Same-reader comparison with other memory systems.** [bench/longmemeval/swap.mjs](bench/longmemeval/swap.mjs) answers with a fixed model, AMB's prompt, and the official judge, changing only the memory: this repository's ledger, or the context another system retrieved in its published [Agent Memory Benchmark](https://github.com/vectorize-io/agent-memory-benchmark) run. [swap-report.mjs](bench/longmemeval/swap-report.mjs) adds a paired McNemar test.

| LongMemEval-S, 500 questions, Haiku 5.5 reads, Sonnet 5.5 judges | Accuracy | Mean context |
|---|---|---|
| agent-longterm-context (16k ledger, current code) | 89.2% | 12.7k tokens |
| agent-longterm-context (16k ledger, 0.2.0) | 88.2% | 12.6k tokens |
| Hindsight (AMB context) | 90.6% | 46.4k tokens |
| hybrid-search (AMB context) | 74.6% | 26.0k tokens |

The gap to Hindsight is not significant (McNemar p = 0.35; 0.12 with 0.2.0); the gap to hybrid-search is (p = 3.2 × 10⁻¹¹).

- **Recall diagnostics** ([#11](https://github.com/kimseungdae/agent-longterm-context/pull/11)): `context_recall` returns `data.diagnostics` (seed hits, sessions shown and omitted, truncated turns, tokens used, budget). The text the model sees is unchanged: identical to the previous build on all 1,410 S renders (470 questions × 4k/8k/16k).
- **Paired retrieval comparison**: `retrieval.mjs --out` writes one line per question (evidence complete, latest-answer-session complete, tokens, recall time), and [retrieval-compare.mjs](bench/longmemeval/retrieval-compare.mjs) compares two such files with an exact McNemar test per budget and question type.
- **`alc import-transcript`** for a Stop hook ([#4](https://github.com/kimseungdae/agent-longterm-context/pull/4)): reads new lines of a Claude Code or Codex transcript (JSONL) and stores user and assistant messages plus a one-line summary of each tool call (role `tool`, e.g. `Bash git status`), under session `conversation:<id>`. `Store.importEventsOnce` skips events with the same session, time, role, and text inside one transaction, so re-reading after a lost or broken cursor, a replaced file, or two concurrent hooks never duplicates history. Do not combine it with `auto-recall --log`, or user messages are stored twice. The Codex parser follows the 2026-12 rollout format (codex-cli 0.170.0).
- **Recall options for coding-agent history** ([#3](https://github.com/kimseungdae/agent-longterm-context/pull/3)), all opt-in on `alc auto-recall`; defaults are unchanged:
  - `--exclude-roles tool` (`excludeRoles` in `Store.recall`/`search`): drops roles from raw candidates. User messages cannot be excluded. In one real bank, 75% of 135k events were tool lines.
  - `--ledger hits`: a matched session shows only the matching turns and the user turns right before and after them, instead of every user message.
  - `--hook-json`: wraps the output as `hookSpecificOutput.additionalContext` for a Codex `UserPromptSubmit` hook.
- **Passage index and `--ledger focus`** ([#6](https://github.com/kimseungdae/agent-longterm-context/pull/6)). Non-tool events are split at natural boundaries into ~1,100-character passages; passages that differ only in whitespace, ISO times, or long hex strings are indexed once (latest wins). `Store.searchPassages` fuses English BM25, Korean bigram BM25, and IDF-weighted coverage with RRF, using exact document frequencies. The `focus` ledger shows matched turns with a rank-based width, centres long messages on the best-matching passage, adds the assistant's reply after a user hit, shows each excerpt once, and leaves out tool lines.

| Real coding history, 69 questions (issue #1), Haiku reads twice, blind Sonnet judge | Accuracy (run 1 / run 2) | Recall time (median) |
|---|---|---|
| Default ledger, 4k | 37.7% / 34.8% | ~1 s |
| Default ledger, 8k | 47.8% / 50.7% | ~1 s |
| 8k, `hits` + `--exclude-roles tool` | 55.1% / 50.7% | 1.1 s |
| 8k, `focus` | **62.3% / 63.8%** | 0.33 s |
| Hindsight recall, 4k (reference) | 44.9% / 44.9% | 6.4 s CPU |

`focus` beats the default 8k ledger in both runs (McNemar p = 0.041 / 0.049) and Hindsight at 4k (p = 0.008 / 0.011); `hits` vs default is not significant (p = 0.125 / equal). These options were designed from the errors on the same 69 questions, so the numbers may be optimistic; they will be re-measured on new questions. On LongMemEval-S (500 questions, 16k, pre-registered) `focus` showed no difference from the default ledger (default vs `focus`: 90.6% vs 89.2%, p = 0.28; 90.4% vs 90.0%, p = 0.87) and placed fewer answer turns in context on multi-session questions (96.7% → 88.4%), so `session` stays the default. See [bench/longmemeval/README.md](bench/longmemeval/README.md#ledger-focus-on-longmemeval-pre-registered-2026-12-07); `swap.mjs` and `retrieval.mjs` take `--ledger`.

## [0.2.0] — 2026-12-07

The release that makes recall work. On LongMemEval-S, Claude Haiku 5.5 went from 68.0% (v0.1, 50 questions) to **92.6% on all 500 questions**, at $0.0065 per question and with no LLM call while storing.

### Benchmark results

| LongMemEval | Configuration | Accuracy | Answer cost per question |
|---|---|---|---|
| S, all 500 questions | Haiku 5.5, 16k-token ledger, answer rules | **92.6%** (95% CI 90.0–94.6) | **$0.0065** |
| S, 50-question sample | Sonnet 5.5, same | 94.0% | $0.086 |
| S, same 50 | Sonnet 5.5, whole history in the prompt | 94.0% | $0.744 |
| S, same 50 | Haiku 5.5, whole history in the prompt | 92.0% | $0.254 |
| M, 100-question sample (~1.5M tokens of history per question) | Haiku 5.5, 32k-token ledger | 87.0% | $0.0139 |
| Oracle (answer sessions only), 500 | Haiku 5.5, answer rules: the reading ceiling | 94.8% | $0.0028 |

Judge: Claude Sonnet 5.5 with the official LongMemEval prompts. How each step contributed (Haiku, all 500): ranked search + auto-recall 84.2% → user ledger 90.0% → answer rules 92.6%. Caveats are listed in the [README](README.md#limits-and-caveats).

### Added

- **Ranked search.** Raw events are ranked by fusing SQLite FTS5 BM25 over a Porter-stemmed word index with a rarity-weighted word-coverage score (RRF). The question itself can be the query. On S, answer sessions now rank in the top 10 for 90.9% of the questions (v0.1: 31.9%).
- **User ledger.** `context_recall` returns raw history grouped by session in date order: every user message of a matched session in full, the assistant's replies only where they matched, the weekday and "N days ago" on each session, and a closing line listing whatever did not fit the budget. Cut messages are marked with their full length.
- **`context_read` tool** (the 8th tool): full text of chosen events plus the neighbouring turns of the same session.
- **`alc auto-recall`** for a Claude Code `UserPromptSubmit` hook: searches with the user's message before the model sees it, attaches the ledger, and with `--log` stores the message with the hook's `session_id`.
- **Answer rules** in the Claude Code skill (`skills/agent-longterm-context/SKILL.md`): six rules for answering from memory (one definite answer, "never mentioned" is unknown and not zero, list then count, relative dates are relative to the session date, latest session wins).
- **`ALC_TZ`**: dates and times are shown in the display time zone (default: the system zone). Storage stays UTC.
- **`ALC_AUTO_RECALL=off`**: lets automation that shares the same Claude settings opt out, so machine prompts are neither stored nor given past context.
- **Benchmark kit** in `bench/longmemeval/`: `run.mjs` (modes `auto`, `alc`, `full`; `--guide`, `--effort`), `retrieval.mjs` (free, LLM-less metrics: session recall and evidence completeness at a token budget), `report.mjs` (with 95% confidence intervals), `chart.mjs`. Data files are streamed, so the 2.7 GB M set runs on an ordinary machine.

### Changed

- `context_recall` shows raw events as the ledger instead of 140-character snippets. With snippets, 45 of 74 wrong answers had an evidence message that was never displayed.
- The query no longer has a 12-term limit for raw-event ranking.
- README rewritten in English with measured results; the Korean README is `README.ko.md`.

### Upgrade notes

- **The database schema moves from 1 to 2 automatically** the first time a bank is opened (adds the word index and the session index, and indexes existing events). Nothing is deleted.
- To get the measured configuration in Claude Code, add the `UserPromptSubmit` hook from [docs/clients.md](docs/clients.md) and copy the skill.
- Tool output labels are still Korean (for example `10일 전`, "10 days ago"). The benchmark ran with these labels.

## [0.1.0] — 2026-12-04

First public version.

- SQLite store with append-only raw events, versioned state items, an operation log, relations, branches, and probes.
- Seven atomic state operations: `ADD`, `UPDATE`, `CONFIRM`, `REJECT`, `LINK`, `BRANCH`, `MERGE`.
- Confirmed vs inferred certainty on every item, shown in separate sections.
- Past state (`STATE at`) and difference between two times (`DIFF`).
- Lexical search in English and Korean (trigram index, Korean particle stripping).
- MCP stdio server with no SDK, CLI, install doctor. Zero npm dependencies.
- First LongMemEval-S pilot: 84.0% with Sonnet 5.5 and 68.0% with Haiku 5.5 on 50 questions, the agent searching by itself.

[0.2.0]: https://github.com/kimseungdae/agent-longterm-context/releases/tag/v0.2.0
[0.1.0]: https://github.com/kimseungdae/agent-longterm-context/tree/4ba2109
