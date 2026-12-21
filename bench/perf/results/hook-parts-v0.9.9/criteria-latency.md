# Split hook: latency and write-load criteria, registered again (2026-12-18, before any speed change)

This file is committed before the speed work (early exit of idle parts, fold caches fixed for one call, WAL kept
small) and before any measurement of it. The accuracy criteria of stage 0 (evidence complete, page size, page 1
identity, overflow, determinism without a writer) stay as they were.

## Why the latency criteria change

The first criteria were absolute: slowest part p95 ≤ 1 s on a first prompt, parts 2..N p95 ≤ 300 ms on a later prompt.
They were below what one hook process costs on this machine: the existing single hook called alone had p95 2,478 ms,
an empty-prompt hook process p95 749 ms. First measurement of the split hook (commit 44c04bc): slowest part p95
**6,623 ms**, parts 2..N on a later prompt p95 **3,403 ms** (four processes at once). Under a writer logging a
300-character line every 10 ms, one call of the existing single hook took 296,513 ms and the four parts did not finish
in 873,986 ms; the WAL grew to 8,977 MB.

The machine's background load also changes the numbers by a factor of two within a day: `baseline-50k.json` (run with
the CPU at 97%, security scanners busy) gave `node -e 0` p50 1,055 ms / p95 2,645 ms and the single hook p95 6,437 ms
(first prompt) / 4,917 ms (later prompt), against 2,478 ms for the same hook a few hours earlier. So the new criteria
compare against a baseline measured **in the same run, interleaved prompt by prompt**.

## Method

- Bank: the 50,000-event LongMemEval-S bank of `bench/perf/parts.mjs`, restored from its pristine copy before each run.
- Prompts: the first 100 LongMemEval-S question texts.
- Baseline code: commit 44c04bc (`git archive 44c04bc bin src`), the single hook (no `--part`). New code: this branch
  after the speed work.
- For each prompt, in this order, on new sessions: `node -e 0`; baseline single hook, first then later prompt; new
  code four parts at once, first then later prompt. p50/p95 over the 100 prompts.

## Criteria

1. **First prompt.** Slowest of the four parts, p95 ≤ baseline single hook first-prompt p95 + 500 ms.
2. **Later prompt.** Parts 2..N p95 ≤ `node -e 0` p95 + 150 ms (a part with nothing to do must stop before loading the
   modules). Part 1 p95 ≤ baseline single hook later-prompt p95.
3. **Under a writer** (another session logs a 300-character chat line every 10 ms through `Store.log`, for the whole
   run): with the new code, the single hook (100 prompts) and the four parts (200 trials, `--log`) each have p95
   ≤ 10,000 ms (the hook timeout); the WAL file, sampled every second, never exceeds 256 MB; boundary errors ≤ 2 / 200.

If one criterion fails, the work stops there and is reported; stages 2 and 3 run only when all of stage 0 passes.
