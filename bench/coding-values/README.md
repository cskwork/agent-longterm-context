# Exact values in coding memory

Version 0.8.3 preserves code formatting when an agent reopens a stored event. It adopts the upstream first-search guidance and limits full state items on later prompts to records supported by the wording of the request. The field test of an additional exact-value answer hint did not meet its adoption criteria.

The old read view replaced line breaks, tabs and repeated spaces with single spaces. Distinct stored files could produce the same displayed text. Version 0.8.3 preserves whitespace in explicitly requested events, puts formatting-sensitive text in a fenced block, and marks clipped excerpts outside the block. Neighboring turns still receive a compact preview. These guarantees apply to text as stored after ingestion.

| Source recovery | v0.8.2 | v0.8.3 |
|---|---:|---:|
| Real user and agent events returned byte-for-byte | 280/400 | 400/400 |
| Stdio MCP read returned the stored text byte-for-byte | 2/14 | 14/14 |
| Haiku 5.5 restored the complete file byte-for-byte | 3/12 | 9/12 |
| Restored file had the expected behavior or parsed content | 3/12 | 11/12 |

The field audit sampled 400 eligible user and agent events from the preceding 30 days by SHA-256 order on event ID, before looking at their contents (9,359 eligible, UTC November 12 through December 11). Each tag served the exact same frozen SQLite snapshot through stdio MCP. Around was zero and the budget was 50,000 so the check measured representation rather than intentional truncation. The grader removed only the record label and an outer presentation fence, then compared the payload with the stored event. All 120 previously changed payloads were recovered. Of those, 119 had multiple lines. Both arms parsed all 400 responses.

A separate fixed on-device Qwen2.5 1.5B reader copied 24 real, short stored records (16 with significant whitespace and eight ordinary controls, independently hash-selected, 20–240 characters, English letters present). Correct whole-file strings: 0/24 → 0/24. Incomplete or invalid local model outputs counted as failures (12/24 baseline, 13/24 candidate). This enriched sample measures copying behavior. The 400-event sample above measures prevalence. For the 12 paired public file-generation tasks, output equivalence was verified on the final implementation.

The 14 tool fixtures cover indentation, tabs, quoted double spaces, a trailing newline, Markdown fences and literal event markers. In a separate 12-file set the reader received a real MCP read response and identical file restoration instructions. It wrote a JSON file field. The grader compared bytes, then checked Python behavior, the allowlisted Makefile recipe, parsed YAML/JSON/tabular structures, or exact text as applicable. Python execution was restricted to the two approved fixture syntax trees. The candidate added a trailing newline in both Python outputs and preserved their behavior. One plain-text output included extra text even though that reader input was byte-identical. A pre-existing edge in the separate raw recall renderer was observed on both baseline and candidate: one 150-token request produced a 204-token raw ledger. The rewritten read renderer passed its own budget checks. A separate budget and Unicode check exercised 1,800 cases, including 1,471 multiple-ID reads.

Run the same script against two checkouts or unpacked packages with Node 22.13 or later.

```sh
node bench/coding-values/read-fixtures.mjs /path/to/baseline
node bench/coding-values/read-fixtures.mjs /path/to/candidate
```

## What changed upstream

The fork adopts the first-search guidance from kimseungdae v0.9.2. The agent sends the original question plus two or three short sets of alternative terms in `queries`. A clipped hit can then be read by event ID. The MCP instructions, tool description, CLI hook reminder and agent guides carry the advice. The existing ranking algorithm already accepts these sets.

The upstream patch introduced a separate paraphrase stress test. The original LongMemEval-S runner, answer-judge prompts, sample selection, dataset reader and standard retrieval/report scripts are byte-identical in the fork parent and upstream v0.9.3. The new protocol counts questions whose first ledger contains the IDs of **all** answer-bearing turns. The keyword writer saw only the question and date. Both our replays and the upstream published per-question file have identical SHA-256 hashes across all 430 rows, six arms and two budgets.

| Question wording, 430 cases | Question only | Same question plus frozen keyword sets |
|---|---:|---:|
| Original, 8k | 391/430 (90.9%) | 403/430 (93.7%) |
| Paraphrased, 8k | 213/430 (49.5%) | 377/430 (87.7%) |
| Original, 16k | 408/430 (94.9%) | 423/430 (98.4%) |
| Paraphrased, 16k | 275/430 (64.0%) | 415/430 (96.5%) |

At 8k the alternative terms gained 169 paraphrases and lost five. They gained 20 original questions and lost eight. The published 90.2% paraphrase result used an exploratory set of terms generated for a retry. The preregistered first-call comparison above scored 87.7%. Automatic pseudo-relevance feedback reached 53.3% on paraphrases and 89.1% on originals at 8k. [Upstream protocol, arms and paired results](https://github.com/kimseungdae/agent-longterm-context/blob/v0.9.3/bench/longmemeval/paraphrase-preregistration.md)

### Actual tool use and final answers

A stratified 24-question sample of the public paraphrases was replayed against three real stdio MCP servers. Each run used Claude Haiku 5.5, an isolated copy of the same question bank, the same 8k configuration, the same instructions, six turns and the two read tools. The agent chose its own arguments. Sonnet 5.5 graded answers blind with the official LongMemEval prompts. The first-call metric is recorded before retries. All 24 questions contribute to each final-answer denominator.

| Measure on 24 questions | cskwork v0.8.2 | kimseungdae v0.9.3 | cskwork v0.8.3 |
|---|---:|---:|---:|
| Sent at least one alternative set on first recall | 24 | 24 | 24 |
| Sent two or three sets on first recall | 14 | 13 | 19 |
| First recall call succeeded | 22 | 23 | 24 |
| First call displayed every supporting event ID | 20 | 21 | 21 |
| Correct final answer | 18 | 16 | 18 |
| Wrong claim / declined / missing final answer | 3 / 3 / 0 | 2 / 5 / 1 | 2 / 4 / 0 |
| Total recall calls | 41 | 44 | 35 |

The fork gained two correct answers and lost two. The upstream run exhausted the turn limit on one question. The reader already supplied synonyms on all baseline questions. This small sample supports fewer calls in this run and leaves the change in answer accuracy unresolved. In a preliminary run the logger discarded two baseline final answers after a first-call error. We corrected the logger and repeated all 72 runs for the table. [Reproduction scripts and paired verdicts](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.3/exact-values-v0.8.3.zip)

### Other upstream changes reviewed

- **v0.9.1 corrected the later-prompt replay.** It excludes records created after the prompt being evaluated. In the upstream author's 150-prompt judging block, the number of items shown in full fell from 252 to 114, and matched items disappearing without a pointer fell from 167 to zero. These are attachment counts. The local comparison below checks missed named records as well as attachment counts. [Upstream correction](https://github.com/kimseungdae/agent-longterm-context/blob/v0.9.3/CHANGELOG.md#091--2026-12-11)
- **v0.9.3 checks the source of confirmed writes.** We ran its time-blocked provenance replay on a local snapshot. All 127 historical operations in this group lacked a linked source event, so zero passed. A subsequent check found that all 127 creation reasons identified document migrations. [Origin audit and transcript replay](../decision-sources/README.md) The heuristic excluded 14 automatic captures. The result identifies missing evidence in the history. It does not determine whether the decisions were correct. Collect linked user evidence on new writes before assessing a stricter confirmation policy in this fork. [Upstream replay](https://github.com/kimseungdae/agent-longterm-context/blob/v0.9.3/bench/provenance/replay.mjs)

## Follow-up prompts in a coding session

Later prompts used to attach full state records on a single incidental match with a confirmed record. The fork now gives priority to literal code references such as a filename, flag or symbol. For ordinary text it checks distinct topic words against the title and body. It can show up to three full items, keeping the existing recall order within each priority level. A named topic can still match several titles. Weak items can appear as short pointers. Manual recall can retrieve the complete list.

These measurements exercised the normal `auto-recall` CLI with a fresh later-turn marker per prompt. A body hit requires a full state entry in the output. A pointer is counted separately. On a frozen public fixture with twelve coding decisions, 16 continuation prompts needed no stored decision, while 24 named or natural-language questions each had one expected record.

| Public fixture, prompts | cskwork v0.8.2 | kimseungdae v0.9.3 | cskwork v0.8.3 |
|---|---:|---:|---:|
| Generic continuations receiving any unrelated full state | 12/16 | 5/16 | 0/16 |
| Correct full record for a code name | 12/12 | 10/12 | 12/12 |
| Correct full record for an ordinary topic question | 12/12 | 12/12 | 12/12 |
| Actual names or symbols in a separate eight-prompt confirmation panel | 8/8 | 3/8 | 8/8 |

A second replay projected the active state of a frozen work bank into isolated local banks and omitted raw history so it could measure state selection directly. Fifteen distinct short continuation wordings from real sessions were replayed as new prompts. The fork reduced incidental full records from 34 to 8. Four of the 15 prompts still showed a full record. Upstream displayed zero. On four real prompts naming an identifier, where the matching state already existed at the time of the request, full target hits were 4/4 on the fork parent, 3/4 upstream and 4/4 on the release. The four prompts are a small naming check. Title matches do not establish the full semantic correctness of an answer.

The longer follow-up that motivated the change was also replayed on a copy of the full database, including all raw events. With an empty later-turn marker, the three versions returned 8, 2 and 0 full state bodies respectively. The release returned a short pointer reminder. A stricter single-word rule removed more noise but also hid every full record of a directly requested topic shared by several titles. The existing budget-and-recovery regression caught this and we retained support for direct topic requests. No historical work prompts or state bodies are included in the public fixtures.

A separate end-to-end check asked Haiku 5.5 to select and run a stored npm smoke script from the real later-turn hook output. In both fork versions all 20 named repositories produced their expected execution receipt, including four with superseded commands. On four repositories with no recorded decision the agent abstained in both versions. One local npm process exceeded the original 20-second harness deadline. The runner retained completed receipts and finished the remaining jobs with a 90-second execution deadline.

## Separate experiment on exact-value answers

The experimental reader hint asks the model to copy the identifier, command, path, or number with its units from the matching recorded fact or decision. It appears beside a visible state item in the coding-oriented focus ledger only when it fits without displacing source text. The following numbers describe the tested hint, which is excluded from the shipped default.

| Paired question or task | Baseline | With state hint |
|---|---:|---:|
| Private answerable coding questions, all required literal groups in final answer | 14/61 | 14/61 |
| Previously reserved portion of the same answerable work questions | 11/45 | 11/45 |
| Explicit UNKNOWN on private unanswerable questions | 0/8 | 0/8 |
| New mixed-project decisions and missing controls, local Qwen2.5 1.5B | 17/24 | 18/24 |
| Same 24 new decisions and controls, Claude Haiku 5.5 | 24/24 | 24/24 |
| Held-out public code questions with source-derived state items, local Qwen | 4/30 | 6/30 |
| Same code questions with source-derived state items, Haiku | 26/30 | 26/30 |
| Synthetic repository commands with the expected execution receipt | 19/20 | 20/20 |

The private bank contained 322 state items and 150,476 events. The previous public report used a different reader prompt and scoring setup. This experiment compares only the new paired answers. The hint actually changed 14/69 private inputs. On those changed inputs alone the net counts were 0 gains and 0 losses. The field comparison had 0 gains and 0 losses. The 45-question subset had 0 gains and 0 losses. The prior preliminary scores were not used as a baseline here. The local reader used temperature zero and a fixed seed. The field grader checks each approved group by case-insensitive substring in the answer field. The public code grader checks case-sensitive identifier boundaries. A separate quotation earns no credit. This metric cannot establish semantic correctness. The exact UNKNOWN format was scored separately. Private prompts and answers stayed on the device.

The state hint needed at least three additional literal-complete work answers, a positive difference on the held-out subset, and preserved fresh answer and abstention controls to ship. The new confirmation set spans flags, settings keys and paths in 18 answerable cases, plus six unsupported property requests. Superseded values receive no credit. On those controls, explicit abstention was 0/6 → 0/6 for Qwen and 6/6 → 6/6 for Haiku. In a separate code panel, eight development questions and two unknowns were set aside before the 24 answerable and six unknown questions were scored. Source-only code inputs were byte-identical across arms; one actual answer per identical request was used in both cells (Haiku 27/30, local Qwen 5/30). The mixed bank additionally contained inferred state items derived from the same source. The two arms executed zero wrong npm commands on the command fixture.

For the 50-question stratified LongMemEval-S control (seed 1, focus 4k), all 50 model inputs were byte-identical. A single real Haiku answer per input, graded blind by Sonnet 5.5 with the repository's official prompt, scored 37/50 for both. This is a compatibility control and supplies no evidence of better general-chat answers.

## Measurement integrity

A preliminary prompt comparison used mutable files and was discarded, including its apparent 14/61 to 21/61 gain. The reported state experiment used read-only input manifests generated from actual MCP initialization and recall results. Each answer was checked against both the sealed message hash and the hash of the provider request. The source restoration experiment used a separate fixed reader prompt. The release parent is v0.8.2 (`c75f82d`), which includes the concurrent Windows project-key fix. Source questions were frozen from v0.8.1. On macOS the two baseline tags produced identical initial instructions and memory contexts for the 69 work questions, both 40-question code banks, 50 public control questions and 24 command tasks. The direct reads were repeated on v0.8.2.

[Reproduction scripts and aggregate results](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.3/exact-values-v0.8.3.zip)
