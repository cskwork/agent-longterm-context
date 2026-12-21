# Speed and size of one growing bank

[scale.mjs](scale.mjs) stores real chat text in **one** bank and times the call the auto-recall hook makes. No LLM, no cost.

1. **Data.** The 19,195 distinct sessions of LongMemEval-S (the 500 haystacks share a pool of sessions), 199,508 messages, 198M characters, stored in date order.
2. **Steps.** The bank grows to each step (10k, 50k, 100k messages, then all). After each step the file size is read.
3. **Queries.** The first 200 LongMemEval question texts are run through `recall` (limit 50) and rendered as an 8k-token ledger, after five warm-up queries. Each query is timed once.

```sh
node bench/perf/scale.mjs --data longmemeval_s_cleaned.json --steps 10000,50000 --queries 200 --out perf.json
node bench/perf/scale.mjs --data longmemeval_s_cleaned.json --root <checkout of another version> --steps 10000,50000 --queries 200
```

`--root` points at a directory that holds `src/` and `package.json` of the version to measure (for example `git archive <commit> src package.json | tar -x -C <dir>`).

## Results (2026-12-17)

One laptop (Intel Core Ultra 5 125H, Windows 11, Node 24.24.0), one run per version, nothing else running. Times are in milliseconds over the 200 queries.

| Version | Messages in the bank | File size | `recall` median | `recall` p95 | `recall` + 8k ledger, median | p95 | max |
|---|---|---|---|---|---|---|---|
| **0.9.7** | 10,000 | 103 MB | **33** | 47 | 88 | 120 | 142 |
| 0.9.6 | 10,000 | 103 MB | 181 | 341 | 229 | 390 | 539 |
| 0.8.0 | 10,000 | 102 MB | 237 | 385 | 269 | 427 | 802 |
| **0.9.7** | 50,000 | 511 MB | **57** | 99 | 124 | 200 | 267 |
| 0.9.6 | 50,000 | 511 MB | 253 | 505 | 296 | 559 | 801 |
| 0.8.0 | 50,000 | 507 MB | 278 | 502 | 305 | 535 | 647 |
| **0.9.7** | 100,000 | 1.0 GB | 51 | 79 | 96 | 131 | 174 |
| **0.9.7** | 199,508 | 2.0 GB | 83 | 152 | 134 | 208 | 261 |

Files: [v0.9.7 10k/50k](results/v0.9.7-10k-50k.json) · [v0.9.7 100k/all](results/v0.9.7-100k-all.json) · [v0.9.6](results/v0.9.6-10k-50k.json) · [v0.8.0](results/v0.8.0-10k-50k.json)

- **0.9.7 against 0.9.6:** the median `recall` is 5.4 times faster at 10,000 messages and 4.4 times faster at 50,000. This is the candidate-filter SQL change in 0.9.7 (`INTERSECT` instead of `rowid IN`). The changelog reports identical results for the two forms on its own test; this run compared times only.
- **Size.** The file is about 10 times the stored text (FTS5 word and trigram indexes plus the passage index): 2.0 GB for 198M characters.
- **Storing.** 880 to 1,270 messages per second in these runs, with no LLM or embedding call. The storing code is the same in 0.9.6 and 0.9.7, and their rates differed by up to 40% between runs, so this measurement cannot rank versions on storing speed.
- **Load matters.** The same measurement taken earlier the same day, while several benchmark runs shared the machine, gave a 0.9.7 median of 97 ms at 10,000 messages and 249 ms at 199,508. Those runs are not published because the load changed during them.
- **Limits.** One run per version, one machine, LongMemEval chat text (short English messages). Long pasted prompts are slower: on the author's coding bank (2,663 messages) a `recall` took 470 ms at the median before 0.9.7.

## Schema upgrade on a large bank (2026-12-18)

[upgrade.mjs](upgrade.mjs) builds a bank with v0.9.4 code (schema 3) and opens copies of it with a newer checkout, the way a user (`alc state`) or the auto-recall hook would. No LLM, no cost.

```sh
git archive v0.9.4 src package.json | tar -x -C <v0.9.4 dir>
node bench/perf/upgrade.mjs build --data longmemeval_s_cleaned.json --root <v0.9.4 dir> --events 182000 --db old.db
node bench/perf/upgrade.mjs time --db old.db --runs 3 --out after.json [--repo <checkout of another version>]
```

- **Bank.** The first 182,000 LongMemEval-S messages in date order, each cut to 400 characters (53.7M characters, 567 MB, schema 3). The message count is close to the author's bank in the 0.9.8 note (182,416 events, 489 MB).
- **Per run.** A fresh copy is opened once with `alc state` (no time limit). Another fresh copy gets one `auto-recall` hook process per prompt until the bank reaches schema 4. Each process is timed from start to exit.
- **Machine.** The same laptop as above, Node 24.24.0, but **other benchmark jobs were running at the same time** (four parallel hook processes of another measurement). Times are slower than on an idle machine and vary between runs; the 0.9.8 note measured 9.4–19.9 s on the author's 489 MB bank.

| Code | `alc state` (full upgrade) | Hook processes until upgraded | Hook time: min / median / max |
|---|---|---|---|
| Before (feb19cc, one transaction) | 87.7 s, 78.2 s, 115.5 s | 1 each (the hook itself upgraded) | 75.7 s, 97.0 s, 98.4 s |
| After (chunks of 1,000 events, hook limit 4 s) | 60.8 s, 58.1 s, 85.3 s | 12, 25, 18 | 4.4 / 4.6 / 5.1 s · 4.6 / 4.9 / 11.3 s · 5.1 / 5.6 / 7.3 s |

Files: [before](results/upgrade-182k-before.json) · [after](results/upgrade-182k-after.json)

- **Before**, the first hook after the update ran 76 to 98 seconds. Under a 15 s hook limit it would be killed, the transaction rolled back, and the next hook would start over, so the bank would never be upgraded from hooks alone.
- **After**, every hook but the last printed one line (`Memory (bank=…) is rebuilding its search index after an update (23,000 of 182,000 events, 12%), so memory was not searched for this prompt. …`, 326–328 characters) and returned. The last hook finished the upgrade and attached the normal recall output, 8,767 characters, the same length as with the old code. Each process committed its progress, so a killed hook loses at most one chunk.
- **Over the limit.** 2 of 55 hook processes took more than 10 s (10.0 and 11.3 s in run 2, while the load from the other jobs grew), which exceeds the Pi and Hermes recall limit of 10 s. Being killed there is safe: the chunk in progress is rolled back and the next call continues. In one process on the same copy (no process start), each open spent 4.2–5.2 s, including the last chunk and the table swap.
- **Not measured:** an idle machine, and the author's real bank.

## The hook while another session keeps writing (2026-12-18 to 21)

[write-load.mjs](write-load.mjs) restores a 50,000-message LongMemEval-S bank, starts a writer process that logs a
300-character chat line through `Store.log` every 10 ms, and runs the single `alc auto-recall` hook on 100 question
texts (first prompt of a new session each). No LLM, no cost.

```sh
node bench/perf/write-load.mjs --data longmemeval_s_cleaned.json --home <dir> --queries 100 --out write-load.json
```

| Code | Hook p50 | p95 | max | Largest WAL |
|---|---|---|---|---|
| before (v0.9.9 candidate, 2026-12-18) | — | one call: **296,513 ms** | — | **8,977 MB** after 1,170 s |
| v0.9.9 | 975 ms | **1,349 ms** | 2,833 ms | **6 MB** |

- **Cause.** The template-line and near-duplicate note caches are keyed by the newest event id. One hook call renders
  the ledger several times to fit its character cap, and every concurrent write emptied both caches in the middle of
  the call, so they were rebuilt thousands of times. The automatic WAL checkpoint (PASSIVE) cannot restart the WAL
  while readers keep coming, so it grew without bound.
- **Fix.** The caches are fixed for one hook call or one `context_recall` (`Store.freezeTemplates`). After a write, a
  WAL over 64 MB is checkpointed with `TRUNCATE`, and `journal_size_limit` is 64 MB.
- The "before" numbers come from the split-hook work (see [hook-parts-v0.9.9](results/hook-parts-v0.9.9/README.md)):
  the same bank and writer, a single call measured before the fix. The v0.9.9 run: [write-load-50k-v0.9.9.json](results/write-load-50k-v0.9.9.json).
