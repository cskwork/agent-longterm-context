# Split hook output (`auto-recall --part k/N`): stage 0 (no LLM) — not shipped

**Outcome: the split hook is not in v0.9.9.** Stage 0 failed its pre-registered latency criteria twice (below), so the
feature (`--part k/N`, page splitting, the page handoff files and lock, `recall.pagesMinWeight`, its doctor check) was
left out of the release. The evidence it would add on the hook path is to be handled in a later version by reading the
rest of a ledger through a tool (resume). Two of its fixes for the single hook under concurrent writes did ship (fold
caches fixed for one call, WAL truncation): [../../README.md](../../README.md#the-hook-while-another-session-keeps-writing-2026-12-18-to-21).
This folder keeps the criteria, results and reasoning; the measurement scripts it names (`bench/perf/parts.mjs`,
`--parts` of the evidence scripts) needed the feature and are not in the release.

2026-12-18, Node 24.24.0, Windows 11, Intel Core Ultra 5 125H, Claude Code 2.1.347. Four UserPromptSubmit entries
(`--part 1/4` .. `4/4`). Page 1 is the existing hook output; pages 2..4 carry the lines of the uncapped 8k focus ledger
that page 1 does not print verbatim, each page at most 9,500 characters.

The criteria were registered before the runs. **Stage 0 did not pass: the latency criteria failed, and the
determinism criterion under a writer could not be measured.** Stages 1 to 3 with an LLM were not run on this code
(stage 1, delivery of four hook outputs, was checked separately with test hooks: 12 of 12 markers in 10 of 10 runs).

**Second round (2026-12-18 to 21), after speed work: stage 0 did not pass again.** Every accuracy, determinism and
write-load criterion passed; the later-prompt latency criteria (registered in [criteria-latency.md](criteria-latency.md)
before the speed work) failed in every run. See [Speed work and stage 0 again](#speed-work-and-stage-0-again) below.
The first-round section that follows is unchanged.

## Results

| criterion | registered | result | |
|---|---|---|---|
| pages over 9,500 chars | 0 | 0 / 1,880 (LongMemEval-S), 0 / 6,128 (LoCoMo, 1,532 questions) | pass |
| page 1 byte-identical to the single hook | 100% | 470 / 470, 1,532 / 1,532 | pass |
| union contains the uncapped 8k ledger | all | 467 / 470, 1,532 / 1,532 | |
| page 4 overflow | ≤ 2% | 3 / 470 (0.6%), 0 / 1,532 | pass (see below) |
| every evidence turn printed, LongMemEval-S | ≥ 414 / 470 (88%) | 380 → **428** (91.1%) | pass |
| same, multi-session | ≥ 94 / 121 | 74 → **100** | pass |
| same, LoCoMo 300 (run.mjs questions) | ≥ 84% | 76.5% → **84.6%** (252 / 298) | pass |
| same, LoCoMo all categories 1-4 | (not registered) | 72.8% → 83.0% (1,271 / 1,532) | |
| determinism, 200 × 4 parts with --log, no writer | 200 / 200 | **200 / 200** identical to a sequential run, 0 boundary errors | pass |
| determinism, writer every 10 ms | ≤ 2 / 200 errors | **not measurable** (see below) | fail |
| slowest part, first prompt, 50k events, p95 | ≤ 1 s | **6,623 ms** (p50 2,453) | fail |
| parts 2..N on a later prompt, p95 | ≤ 300 ms | **3,403 ms** (p50 821), four processes at once | fail |

Per question type, every evidence turn printed (single hook → four parts): knowledge-update 67 → 71 / 72, multi-session
74 → 100 / 121, single-session-assistant 56 → 56 / 56, single-session-preference 21 → 27 / 30, single-session-user
62 → 62 / 64, temporal-reasoning 100 → 112 / 127.

## Changes made during stage 0 (each re-measured from the start)

1. **Packing.** The first run filled pages in ledger order. A line that did not fit moved to the next page and left
   700 to 2,700 characters empty, so page 4 overflowed on **25 / 470 (5.3%)** questions (1 to 4 lines each; union
   contained the uncapped ledger on 453 / 470). Pages are now filled first-fit (each line goes to the first page with
   room, with its section and session headings repeated on that page): 3 / 470. All other stage 0 numbers were the same.
   File: `evidence-lme-s470-seqfill.jsonl` (first run), `evidence-lme-s470.jsonl` (final).
2. **Delivery.** The first design recomputed the ledger in every part. Without any writer, 2 of 200 trials had a
   boundary error: part 1's `--log` line, although its session is excluded from the search, changes the full-text
   statistics (bm25 document frequencies), so a part that read the index after it saw a different ranking. As the
   design document prescribed for this case, delivery now uses a handoff: the part that takes the lock computes once and
   writes one file per page (`<ALC_HOME>/pages/<bank>/<sha1(session, N, prompt)>/p<k>.json`), the other parts wait up to
   8 s, read their file and delete it; folders older than 10 minutes are removed. A part that waits longer computes
   alone. With the handoff: 200 / 200.

## Why the two failing criteria failed

- **Latency.** On the same bank and the same 100 questions, the existing single hook called alone takes p50 1,467 ms,
  p95 2,478 ms, and starting the process for an empty prompt takes p50 428 ms, p95 749 ms. The registered limits
  (1 s for the slowest part, 300 ms for parts 2..N) are below what one hook process costs on this machine. Four
  processes at once add CPU contention (6.6 s p95). Parts 2..N on a later prompt stop before opening the bank, but
  after loading the modules; called alone that is p50 373 ms, p95 720 ms.
- **Writer every 10 ms.** Not a property of the split: one call of the existing single hook took 296,513 ms while
  another session logged a 300-character line every 10 ms, and the four parts did not finish in 873,986 ms. The fold
  and template caches are keyed by the newest event id, so every concurrent write empties them in the middle of a call
  that renders the ledger several times; the WAL also cannot be reset while hooks read (8,977 MB after 72,085 writes in
  1,170 s). Whole LongMemEval answers as the written lines grew the WAL past 10 GB.

## Commands

```sh
node bench/longmemeval/evidence-loss.mjs --data longmemeval_s_cleaned.json --out evidence.jsonl --conditions hook --parts 4 --cache <dir>
node bench/longmemeval/evidence-loss.mjs --summary evidence.jsonl
node bench/locomo/evidence_recall.mjs --data locomo10.json --hook --parts 4 --sessions-per-conv 3 --home <dir> --json locomo-300.json
node bench/locomo/evidence_recall.mjs --data locomo10.json --hook --parts 4 --home <dir> --json locomo-all.json
node bench/perf/parts.mjs --data longmemeval_s_cleaned.json --home <dir> --queries 100 --skip determinism --out latency-50k.json
node bench/perf/parts.mjs --data longmemeval_s_cleaned.json --home <dir> --trials 200 --skip latency,writer
```

## Speed work and stage 0 again

The owner decided to make the hook faster first and to judge latency against the existing single hook measured in the
same run (criteria registered in [criteria-latency.md](criteria-latency.md), commit a4adbdb, before any speed change).

### Changes (src)

1. **Idle parts stop first** (6142ec7, d69bcd9). On a later prompt a part k > 1 whose marker file exists stops right
   after reading the hook JSON, before loading any other module (it reads `--part` and the storage folder itself). In the
   process: 106 → 73 ms after Node starts.
2. **Fold caches fixed for one call** (6142ec7). `Store.freezeTemplates` keeps the template-line and near-duplicate
   note indexes for one hook call or one `context_recall`, instead of dropping them whenever the newest event id
   changes. Applies with or without `--part`. Single hook while another session logs every 10 ms: 296,513 ms → 2.2 s.
3. **WAL kept small** (6142ec7). After a write, if the WAL is over 64 MB, `wal_checkpoint(TRUNCATE)`;
   `journal_size_limit` 64 MB. Under the writer: 8,977 MB → 16 MB at most.
4. **Handoff race** (204e4b7). Found in the first re-run: a part that found the handoff folder but not yet its lock
   file (the computing part had not written it within 20 ms under load) treated the folder as stale and removed it; the
   computing part then failed with `ENOENT` on rename (hook error `INTERNAL`). A missing lock file now counts from the
   folder's creation time. Log of that run (paths replaced): `perf-50k-r2a-crashed.log`.

Output unchanged: on the 50k bank, 30 / 30 prompts gave byte-identical output from 44c04bc's single hook, the new single
hook and the new page 1; `npm test` passes; the stage 0 evidence numbers below are identical to the first round.

### Results

| criterion | registered | result | |
|---|---|---|---|
| every evidence turn printed, LongMemEval-S | ≥ 414 / 470 | **428** (multi-session 100 / 121) | pass |
| same, LoCoMo 300 | ≥ 84% | **84.6%** (252 / 298) | pass |
| same, LoCoMo all categories 1-4 | (not registered) | 83.0% (1,271 / 1,532), 0 pages over 9,500, page 1 identical 1,532 / 1,532 | |
| pages over 9,500 chars / page 1 identical / page 4 overflow | 0 / 100% / ≤ 2% | 0 / 100% / 3 / 470 | pass |
| determinism, 200 × 4 parts with --log, no writer | 200 / 200 | 200 / 200, 0 boundary errors | pass |
| writer every 10 ms: single hook p95 (100 prompts) | ≤ 10,000 ms | 2,271 ms (max 2,633) | pass |
| writer: slowest of 4 parts p95 (200 trials, --log) | ≤ 10,000 ms | 6,365 ms (**max 10,591**) | pass |
| writer: boundary errors / WAL max | ≤ 2 / 200, ≤ 256 MB | 0 / 200, 16 MB | pass |
| first prompt, slowest part p95 | ≤ baseline first p95 + 500 | r3 4,968 vs 4,922; **r4 3,598 vs 3,948** | fail, then pass |
| later prompt, parts 2..N p95 | ≤ `node -e 0` p95 + 150 | r3 2,099 vs 1,970; r4 1,651 vs 1,476 | **fail** |
| later prompt, part 1 p95 | ≤ baseline later p95 | r3 3,793 vs 3,229; r4 2,801 vs 2,385 | **fail** |

Latency runs (50k events, 100 prompts, baseline `git archive 44c04bc bin src` measured in the same run):

| run | code | order within a prompt | `node -e 0` p50 / p95 | baseline first p95 | baseline later p95 | slowest part first p50 / p95 | parts 2..N later p50 / p95 | part 1 later p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| r2 | d69bcd9 | baseline first | 451 / 729 | 3,454 | 1,918 | 3,190 / 4,550 | 678 / 1,097 | 1,200 / 2,403 |
| r3 | 204e4b7 | baseline first | 322 / 1,820 | 4,422 | 3,229 | 2,128 / 4,968 | 513 / 2,099 | 907 / 3,793 |
| r4 | 204e4b7 | alternated (odd prompts: new code first) | 274 / 1,326 | 3,448 | 2,385 | 1,501 / 3,598 | 401 / 1,651 | 631 / 2,801 |

r2 stopped in the determinism phase on the handoff race above (its latency phase had finished). Another worker ran
measurements on the same machine during these runs; the empty process alone varied from p95 729 ms to 1,820 ms.

### Why the later-prompt criteria fail

- **Parts 2..N** do no work but are four Node processes started at once next to part 1, which runs a search. The
  criterion compares their p95 with one empty process started alone. On a quiet machine the gap is small (in-process
  73 ms after start), but the tail of four concurrent starts is 175 to 280 ms above the single empty process in r3/r4.
- **Part 1** on a later prompt does the same work as the single hook, but starts at the same time as three other
  processes, and reads the union of all parts' marker files (more lines count as already shown). In r4 its p50 is
  631 ms against the baseline's 591 ms, the p95 2,801 against 2,385 ms.

Stages 1 to 3 were not run on this code.

### Commands (second round)

```sh
git archive 44c04bc bin src | tar -x -C <base dir>
node bench/perf/parts.mjs --data longmemeval_s_cleaned.json --home <dir> --queries 100 --trials 200 --base <base dir> --out perf-50k-r3.json
node bench/perf/parts.mjs --data longmemeval_s_cleaned.json --home <dir> --queries 100 --base <base dir> --alternate --skip determinism --out latency-50k-r4-alternate.json
node bench/longmemeval/evidence-loss.mjs --data longmemeval_s_cleaned.json --out evidence-lme-s470-r3.jsonl --conditions hook --parts 4 --cache <dir>
node bench/locomo/evidence_recall.mjs --data locomo10.json --hook --parts 4 --sessions-per-conv 3 --home <dir> --json locomo-300-r3.json
node bench/locomo/evidence_recall.mjs --data locomo10.json --hook --parts 4 --home <dir> --json locomo-all-r3.json
```
