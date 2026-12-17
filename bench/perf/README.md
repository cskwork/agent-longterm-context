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
