# Empirical results for v0.8.5

This release ships a repeatable evaluation. The memory runtime source digest is identical in v0.8.4 and v0.8.5. The measured production change in decision provenance came in v0.8.4. No ranking parameters were tuned on the public engineering or conversation questions for this release.

## Real engineering issues

GitHub identifies which merged PR closed each issue. We sampled 250 merged PRs per repository. The snapshot contains 101 Click and 110 Flask PRs that touched Python implementation files. Eighty issue titles have a unique closing PR in this corpus. Click supplied the development cases. Flask was reserved for confirmation. The query contains the issue title with numeric references removed. The remembered change contains the PR title and the changed implementation paths.

| Repository | Correct first PR | Correct PR in first three | Direct FTS5 BM25 in first three | Paths-only memory in first three |
|---|---:|---:|---:|---:|
| Click | 28/45 | 39/45 | 35/45 | 3/45 |
| Flask | 24/35 | 31/35 | 30/35 | 2/35 |
| Both repositories | 52/80 | 70/80 | 65/80 | 5/80 |

Including the short description of the change alongside its paths gained 36 Click issues and 29 Flask issues at top three, with zero losses. The comparison used the same questions, PRs and file paths. Against the stronger BM25 reference the gains and losses were 5/1 on Click and 1/0 on Flask. Three issue titles matched PR titles exactly after normalization. Excluding them left 67/77 correct at top three. Both fork versions had identical per-issue retrieval outcomes.

For a codebase memory, keep the short description of the change with the implementation paths. On this sample that choice recovered 65 additional issues. The ALC advantage over direct BM25 was smaller at five net issues (six gains, one loss, two-sided exact paired p = 0.125).

One Flask issue asked for automatic escaping of SVG files. The linked fix, “Add .svg to select_jinja_autoescape,” ranked second and changed `src/flask/app.py`. On another issue about the debugger’s request object, “new preserve context implementation” fell outside the first ten. [SVG issue](https://github.com/pallets/flask/issues/4831) · [SVG fix](https://github.com/pallets/flask/pull/4840/files) · [Debugger issue](https://github.com/pallets/flask/issues/2836) · [Debugger fix](https://github.com/pallets/flask/pull/4666/files)

## Actual reader decisions

Each reader saw the same three or fewer visible change records in an order independent of their rank. It returned a PR number and one changed implementation file or abstained. Each of the 35 Flask questions had a matched control with its linked PR withheld. Four supported questions already lacked the linked PR among the available records. Thus 70 evaluated cases used 66 distinct prompt payloads per run. The outcome being checked is navigation to the GitHub-linked change; another PR can still discuss a related subject.

| Reader | Correct PR and file, all 35 | Correct when gold was visible, 31 | Correct abstentions, 35 controls | False claims, 35 controls | Malformed controls |
|---|---:|---:|---:|---:|---:|
| Always take the first-ranked record | 24 | 24 | 0 | 35 | 0 |
| Always abstain | 0 | 0 | 35 | 0 | 0 |
| Claude Haiku 5.5, run 1 | 30 | 30 | 27 | 7 | 1 |
| Claude Haiku 5.5, run 2 | 30 | 30 | 28 | 5 | 2 |
| Local Qwen2.5 1.5B, each of two runs | 17 | 17 | 15 | 20 | 0 |

On supported cases Haiku gained seven correct selections and lost one relative to taking the top-ranked PR. Qwen gained five and lost twelve. Haiku's two runs had seven case-level verdict changes across the 70 cases despite equal positive totals. Four independent reader runs made 280 real public inference requests. No provider errors or missing replies occurred. Malformed outputs remain in the denominator. The local reader used temperature zero and seed 1848. The frozen answers in the kit reproduce the recorded verdicts. Fresh model responses can vary.

## Independent public conversations

We replayed the complete, hash-verified LongMemEval-S file and cross-checked the original retrieval script. All 470 per-question completeness verdicts agreed at both budgets on both implementations. The portable 48-question subset keeps all original distractor sessions and selects eight answerable questions per type. It uses neutral session names. Only the evaluator sees the gold event positions.

| Single original query | All evidence-turn IDs displayed | Some displayed | None displayed |
|---|---:|---:|---:|
| Full answerable set, 4k tokens | 376/470 | 71 | 23 |
| Full answerable set, 8k tokens | 424/470 | 35 | 11 |
| Portable subset, 4k tokens | 39/48 | 5 | 4 |
| Portable subset, 8k tokens | 41/48 | 4 | 3 |

The v0.8.3 and v0.8.5 verdicts were identical on this panel. Presence of an event ID measures source availability; the displayed excerpt can be clipped. The 30 questions without answer-turn labels are excluded from this metric. [Pinned dataset](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/tree/98d7416c24c778c2fee6e6f3006e7a073259d48f)

## Decision provenance

| Normal import, history and read paths | cskwork v0.8.3 | kimseungdae v0.9.3 | cskwork v0.8.5 |
|---|---:|---:|---:|
| Correct user source on choices, plans and rejections | 0/24 | 0/24 | 24/24 |
| False confirmations on non-decision tool results | 24/24 | 24/24 | 0/24 |
| Document-only controls kept without a user citation | 8/8 | 8/8 | 8/8 |

The default fixture and alternate seed 91007 exercised repeated short answers, cross-session distractors and split imports. Re-importing each bank preserved its decisions and sources. Seeds change nuisance details, so their case counts are reported separately. In the preceding release, 25 actual user choices from 13 private sessions also passed source readback. Those private records are excluded from this public kit. [Original field study](https://github.com/cskwork/agent-longterm-context/blob/v0.8.4/bench/decision-sources/README.md)

The upstream v0.9.3 provenance patch checks decisions submitted through `context_apply`. Our comparison above exercises automatic transcript capture. The upstream paraphrase evaluation also tests a separate feature. The fork adopted its first-search alternative terms after reproducing all 430 result rows. At 8k those terms raised complete evidence on paraphrases from 213/430 to 377/430. In a separate live run, the fork answered 18/24 correctly before and after adopting the guidance, and used 41 then 35 recall calls. [Upstream v0.9.3](https://github.com/kimseungdae/agent-longterm-context/releases/tag/v0.9.3) · [Paired paraphrase and answer results](https://github.com/cskwork/agent-longterm-context/blob/v0.8.3/bench/coding-values/README.md#what-changed-upstream)

## Repeatability and use

The standalone archive runs both engines with Node and its built-in SQLite FTS5. The official macOS Node 22.13.0 binary failed the FTS5 check. Node 22.16.0 reproduced the reference fingerprint on the same machine. A macOS run with kernel-denied networking, an empty executable search path and no credential environment also reproduced it. Hosted Windows and Linux runs returned the same result from both the checkout and the bundled npm package. The same-build v0.8.4 control produced zero paired gains or losses. A default run validates the kit file hashes and the full reference fingerprint. The report retains separate per-case verdicts for every panel.

```sh
node run.mjs --out report.json
```

Reference fingerprint for v0.8.3 against v0.8.5, seed 1848:

```text
5c092cd7bfc5296ae520e70655ac3ec62bdba4a92b729e6707e5252bd8ec7a79
```

[Standalone offline kit](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.5/portable-eval-v0.8.5.zip) · [Full evidence and platform reports](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.5/portable-evidence-v0.8.5.zip) · [Cross-platform runs](https://github.com/cskwork/agent-longterm-context/actions/workflows/portable-eval.yml?query=branch%3Amain) · [Protocol](PROTOCOL.md) · [Reader interchange and full dataset](README.md)
