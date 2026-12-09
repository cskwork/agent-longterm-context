# Session-aware auto-recall: all evaluations

This page collects every evaluation behind the auto-recall changes in 0.5.0 and 0.6.0. Each section names the script and the result file, so each number can be checked. The final comparison is [section 4](#4-final-comparison-no-memory-vs-hindsight-vs-alc-multi-turn), and the recommendation is [at the end](#recommendation).

## What changed

Before 0.5.0, the `UserPromptSubmit` hook searched memory on every prompt and attached the full ledger each time ("as is"). From 0.5.0, auto-recall is session-aware ("to be"):

1. **First prompt of a session:** full recall at `recall.budget`, as before.
2. **Later prompts:** search again. Drop past context that is already in this conversation (this session's events) or was already attached (ids in the session marker). Attach the rest only when its best weight is at least `recall.laterMinWeight` (10), at `recall.laterBudget` (0.5.0: 2000, 0.6.0: 8000).
3. **Otherwise:** a one-line `<memory reminder>` to use `context_recall` / `context_read`.

**Weight:** one past passage's weight is the sum of the rarity weights `ln(1 + passages / df)` of the prompt words it contains. In this formula, `df` is the number of passages that contain the word. Two or three fairly rare words in one passage pass 10.

The Hindsight hook did steps 1 and 3 only (it never re-recalled; `autoInjectEveryTurns` defaulted to 0).

## Summary

| Evaluation | Turns | As is (every prompt) | 0.5.0 (later 2k) | 0.6.0 (later 8k) |
|---|---|---|---|---|
| Real sessions: chars attached on later prompts, 14 days | multi | 51.9M | 3.2M | 14.8M |
| LongMemEval-S 500, question as a later prompt | single | 92.6% (16k) | 74.0% | 85.8% |
| ↳ questions where the gate attached context (389) | single | 93.8% | 74.8% | **92.0%** |
| ↳ questions with the reminder only (111) | single | 88.3% | 71.2% | 64.0% |
| LoCoMo, 20 sessions × 10 questions, later questions (180) | multi | 78.3% (8k) | 68.9% | 73.9% |
| **Final: LoCoMo, 30 × 10, all 300 (Hindsight 66.7%, no memory 0.0%)** | multi | **79.7%** | 71.7% | **75.7%** |
| ↳ later questions where the gate attached context | multi | 86.8% / 92.0% | 80.9% (68) | **92.0%** (50) |
| ↳ later questions with the reminder only | multi | 73.2% / 73.1% | 61.6% (112) | 66.9% (130) |

"As is" in the ↳ rows is the same questions under every-prompt recall. Where two values appear, the first is for the 0.5.0 subset and the second is for the 0.6.0 subset.

**Conclusion.** When the gate attaches context, 8k matches every-prompt recall in both benchmarks, and 2k does not. So 0.6.0 sets `laterBudget` to 8000. That attaches about 72% less than every-prompt recall on real sessions. The weak spot is the reminder-only path; see the known limits below.

## 1. Real sessions: what first-prompt-only recall leaves out

- **Data:** 28 Claude Code sessions of one user (14 days, 2,376 later prompts). The data is private, so only the scripts and the aggregates are here.
- **Scripts:** [../migrated-history/session_recall_extract.mjs](../migrated-history/session_recall_extract.mjs) and [../migrated-history/judge_session_recall.py](../migrated-history/judge_session_recall.py). Each prompt is recalled with `until` = the prompt time.
- **Judge:** Sonnet 5.5 labels the extra context `needed`, `helpful`, or `irrelevant`.

| Sample | needed | helpful | irrelevant |
|---|---|---|---|
| First-prompt recall (28) | 5 (18%) | 5 (18%) | 18 (64%) |
| Later prompts, every-prompt extra context, random (120) | 1 (0.8%) | 26 (22%) | 93 (78%) |
| Later prompts with fresh weight ≥ 10 (120 of 785) | 6 (5.0%) | 57 (47.5%) | 57 (47.5%) |
| Same 121 needed/strong prompts at later budget 2000 | 5 | 46 | 60 (+9 empty) |

- Every judged `needed` case had a fresh weight of 10 or more. None of the 79 random later prompts below 10 was `needed`.
- An estimated 1.6% of later prompts need past context that is not in the conversation.

| Later-prompt rule | Prompts attached | Median when attached | 14-day total |
|---|---|---|---|
| Every prompt | 97.6% | 25,283 chars | 51.9M |
| Weight ≥ 10, budget 8000 | 33.0% | 18,099 chars | 14.8M |
| Weight ≥ 10, budget 2000 | 29.7% | 4,903 chars | 3.2M |

- **Agent tool use:** In the Hindsight period, the agents called memory search or read tools on later prompts 33 times in 3,265 prompts (1.0%).
- **Details:** [../../docs/migration-from-hindsight.md](../../docs/migration-from-hindsight.md).

## 2. LongMemEval-S: a later prompt that needs memory (single turn)

- **Runner:** `bench/longmemeval/run.mjs --mode later [--later-budget N] [--later-min-weight N]`.
- **Fixed settings:** Haiku 5.5 answers, Sonnet 5.5 judges, answer rules (`--guide`), the same 500 questions (seed 1).
- **Simulation:** Each question is treated as a later prompt with nothing attached before. This is the worst case, because a real later prompt also has the first recall and the conversation.

| File | Configuration | Accuracy |
|---|---|---|
| [s500-ledger-guide-haiku-5-5.jsonl](../longmemeval/results/s500-ledger-guide-haiku-5-5.jsonl) | as is: 16k ledger on every question | 92.6% |
| [s500-ledger2k-guide-haiku-5-5.jsonl](../longmemeval/results/s500-ledger2k-guide-haiku-5-5.jsonl) | control: 2k ledger on every question | 74.4% |
| [s500-later-w10-b2000-haiku-5-5.jsonl](../longmemeval/results/s500-later-w10-b2000-haiku-5-5.jsonl) | 0.5.0: gate 10, 2k, else reminder | 74.0% |
| [s500-later-w10-b8000-haiku-5-5.jsonl](../longmemeval/results/s500-later-w10-b8000-haiku-5-5.jsonl) | 0.6.0: gate 10, 8k, else reminder | 85.8% |

- **Gate share:** 77.8% of the questions pass the gate.
- **Budget effect:** 2k vs 16k on every question differ by 9 vs 100 questions that only one of them got right (p < 0.001). So the 2k budget alone costs about 18 points.
- **Gate and reminder effect:** 0.5.0 vs the 2k control differ by 33 vs 35 (p = 0.90). So the gate and the reminder cost nothing measurable.
- **0.6.0 vs as is:** 8 vs 42 (p < 0.001). The whole gap is in the reminder-only questions (64.0% vs 88.3%). On the 389 gated questions, 0.6.0 scores 92.0% and as-is scores 93.8%.
- **Search on reminder:** On the reminder only, the model searched by itself in all 111 questions.
- **Cost per run:** answers $0.6 to $1.4, judge about $9.4.

Per type and further detail: [../longmemeval/README.md](../longmemeval/README.md#later-prompts-in-a-session---mode-later-050).

## 3. LoCoMo: real multi-turn sessions

- **Runner:** [../locomo/run.mjs](../locomo/run.mjs). LongMemEval asks one question per bank, so it cannot show what happens inside a conversation. LoCoMo has many questions per conversation.
- **Banks:** each of its 10 conversations is stored in a bank, one event per message.
- **Sessions:** 20 simulated chat sessions (2 per conversation), each with 10 questions in a row in one Claude session (`--session-id`, then `--resume`). Earlier questions, attached memory, and answers stay in the conversation.
- **Hook path:** before each question, the real `alc auto-recall --session` runs.
- **Fixed settings:** Haiku 5.5, Sonnet 5.5 judge, first-prompt budget 8000, `focus` ledger, and the same system prompt in every condition. Category 5 (adversarial) is left out.
- **Results:** [../locomo/results/multiturn-20x10-haiku-5-5.jsonl](../locomo/results/multiturn-20x10-haiku-5-5.jsonl).

| Condition | All (200) | First (20) | Later (180) | Median input tokens, later | Cost |
|---|---|---|---|---|---|
| every: full 8k on every prompt | 78.0% | 75.0% | 78.3% | 80,260 | $8.19 |
| later2k (0.5.0) | 69.5% | 75.0% | 68.9% | 33,825 | $4.48 |
| later8k (0.6.0) | 75.0% | 85.0% | 73.9% | 44,683 | $4.81 |

- **Paired later questions:**
  - later2k vs every: 7 vs 24 (p = 0.003).
  - later8k vs every: 9 vs 17 (p = 0.17).
  - later8k vs later2k: 20 vs 11 (p = 0.15).
- **Judge noise:** the first questions get identical recall in every condition, yet scores 75% vs 85%. This shows the noise of one judge run on 20 questions.
- **Search on reminder:** with only the reminder, the model searched by itself in 38 of 112 (2k) and 22 of 130 (8k) questions. Most times it answered from the conversation so far. In the single-turn LongMemEval run, it searched every time.
- **Small banks:** a LoCoMo bank is one conversation (hundreds of passages), so word weights are small and few later questions pass the gate (28 to 38%). In the real bank (53,646 passages), weights are larger.

## 4. Final comparison: no memory vs Hindsight vs ALC (multi-turn)

This is one run with five conditions, made on 2026-12-08 with LoCoMo and [../locomo/run.mjs](../locomo/run.mjs). Everything except the memory is held fixed:

- **Sessions:** 30 sessions (3 per conversation), 10 questions in a row each, 300 questions per condition. Every condition gets the same questions in the same order.
- **Models and limits:** Haiku 5.5 answers, a Sonnet 5.5 judge, and the same limits for every condition.
- **System prompt:** one system prompt for all five conditions. It names no memory system, tag, or tool.
- **Statistics:** paired exact McNemar on the same questions, Holm-corrected over the 10 pairs. The 95% CIs come from a bootstrap over sessions.
- **Files:** [../locomo/results/final-5cond-30x10-haiku-5-5.jsonl](../locomo/results/final-5cond-30x10-haiku-5-5.jsonl) and [../locomo/results/final-5cond-30x10-report.md](../locomo/results/final-5cond-30x10-report.md). The report is the output of [../locomo/report.py](../locomo/report.py).

The five conditions:

| Condition | What the model gets |
|---|---|
| `none` | The harness only: no hook and no memory tools. |
| `hindsight` | The Hindsight hook's default (`autoInject: "reflect"`, never re-injected): Hindsight's reflect answer on the first prompt and nothing on later prompts. The model also gets Hindsight recall as a tool. Each conversation was stored with Hindsight's own retain (LLM fact extraction, 272 documents), and consolidation was allowed to finish ([../locomo/hindsight_ingest.mjs](../locomo/hindsight_ingest.mjs), [../locomo/hindsight_mcp.mjs](../locomo/hindsight_mcp.mjs)). |
| `every` | ALC before 0.5.0: the full 8k recall on every prompt. |
| `later2k` | ALC 0.5.0 defaults. |
| `later8k` | ALC 0.6.0 defaults. |
| `later8kr` | ALC 0.6.2: the same flags as `later8k`, with the new reminder wording (run after the other five, on the same questions and order). |

| Condition | All [95% CI] | First (30) | Later (270) [95% CI] | Median input tokens, later turns | Cost (answers + judge) |
|---|---|---|---|---|---|
| none | 0.0% | 0.0% | 0.0% | 1,076 | $5.49 |
| hindsight | 66.7% [62.0, 71.7] | 80.0% | 65.2% [60.0, 70.7] | 22,671 | $6.98 |
| every | **79.7%** [75.0, 84.3] | 80.0% | **79.6%** [75.2, 83.7] | 80,070 | $12.30 |
| later2k | 71.7% [67.0, 76.3] | 83.3% | 70.4% [65.2, 75.6] | 30,568 | $6.49 |
| later8k | 75.7% [70.7, 80.7] | 86.7% | 74.4% [69.6, 79.3] | 43,861 | $7.10 |
| **later8kr** (0.6.2: later8k + new reminder) | **78.7%** [74.3, 83.3] | 86.7% | **77.8%** [73.0, 82.6] | 45,026 | $7.26 |

Paired results on all 300 questions. "A only" and "B only" count the questions that only one of the two got right.

| A vs B | A only | B only | p (Holm) | Reading |
|---|---|---|---|---|
| every vs hindsight | 62 | 23 | **0.0002** | ALC every-prompt beats Hindsight |
| later8k vs hindsight | 54 | 27 | **0.014** | ALC 0.6.0 beats Hindsight |
| later2k vs hindsight | 57 | 42 | 0.24 | no significant difference |
| every vs later2k | 36 | 12 | **0.0036** | 2k on later prompts loses accuracy |
| every vs later8k | 27 | 15 | 0.24 | no significant difference (point estimate −4.0) |
| later8k vs later2k | 26 | 14 | 0.24 | no significant difference (point estimate +4.0) |
| any memory vs none | 200 to 239 | 0 | < 0.0001 | memory is required for these questions |
| later8kr vs hindsight | 59 | 23 | **0.0008** | ALC 0.6.2 beats Hindsight |
| later8kr vs every | 17 | 20 | 0.74 | no significant difference (point estimate −1.0) |
| later8kr vs later8k | 20 | 11 | 0.45 | the new reminder: +3.0, not significant |

(Holm over the 15 pairs of six conditions; the five-condition values above are from the 10-pair correction.)

**The reminder fix (0.6.2).** In 0.6.0 the reminder said "for earlier decisions, reasons, or work… call context_recall", and models answered from the first-prompt ledger: they searched in 23 of 197 reminder turns. The new wording says memory was searched only for the first prompt, to search before answering when the answer is not in the conversation, and to search again with related words and in the other language for lists. Models then searched in 49 of 197, and reminder-turn accuracy rose from 69.5% to 73.6% (every-prompt on the same questions: 76.1%). Multi-hop rose from 39.2% to 49.0%, the same as every-prompt. Hindsight's 60.8% is still higher, but the paired difference is not significant (11 vs 5, p = 0.21). Median input tokens on later turns: 45,026 (0.6.0: 43,861; every-prompt: 80,070).

By LoCoMo category, Hindsight is best on multi-hop questions: category 1 gives Hindsight 60.8%, every 49.0%, and later8k 39.2% (n = 51). It is weaker on single-hop questions: category 4 gives Hindsight 68.6%, every 90.3%, and later8k 85.7% (n = 175). Its LLM-extracted facts join information across sessions, and ALC's raw-message ledger finds exact single facts.

Later turns by what was attached:

| Condition | Later turns | Accuracy | Same questions under every |
|---|---|---|---|
| later8k, gate attached 8k | 73 | 87.7% | 89.0% |
| later8k, reminder only | 197 | 69.5% (the model searched in 23) | 76.1% |
| later2k, gate attached 2k | 101 | 85.1% | 87.1% |
| later2k, reminder only | 169 | 61.5% (the model searched in 40) | 75.1% |
| hindsight, nothing attached | 270 | 65.2% (the model searched in 97) | 79.6% |

## 5. Continuation block: replay of real transcripts

**Question.** A new coding session usually continues earlier work in the same project, but its first prompt seldom says so ("계속", "다음 단계 진행해"). Does the first-prompt search bring back where the work left off, and does a block chosen by structure (the end of the most recent human session of the same project) do better?

**Setup.** The author's Claude Code and Codex transcripts: 71 sessions in 15 projects (git repositories, worktrees merged), of which 34 were started by a person, 8 were Orca worker sessions and 29 were chat-title or branch-name prompts. Every event was imported in time order. Each user prompt of a human session was answered from the banks exactly as they were at that moment (no later event visible). First prompt as in the hook (focus ledger); later prompts only when the weight is at least 10. The continuation block is the shipped `Store.continuation()`. No LLM. The transcripts are private; only these counts are published.

| Condition | First-prompt tokens p50 / p95 | Empty first prompt | Tokens attached, all sessions | First-prompt units from other projects | Picked the continued session (9) | Mentioned a file the session then touched (21) |
|---|---|---|---|---|---|---|
| One bank, current import, 8k | 6,822 / 7,828 | 35% | 669,101 | 82% | 0 | 0 |
| One bank, final answers only (PR #23), 8k | 2,952 / 7,872 | 35% | 476,430 | 84% | 0 | 0 |
| Per-project banks, 8k | 0 / 5,028 | 59% | 105,769 | 0% | 0 | 0 |
| Per-project banks, 4k | 0 / 3,159 | 59% | 78,613 | 0% | 0 | 0 |
| Per-project + continuation block, 4k total | 940 / 3,293 | 29% | 75,207 | 0% | 8 | 9 |
| **Continuation block only (1,400)** | 781 / 1,304 | 29% | 33,183 | 0% | 8 | 9 |
| One bank + continuation block, 8k | 3,628 / 7,871 | 6% | 488,563 | 80% | 8 | 9 |

- "Continued session": among earlier human sessions of the same project, the one(s) sharing the most edited or read files (directory/name) with the new session. 9 sessions had such evidence. This truth does not use the rule that picks the block.
- "Mentioned a file": the first-prompt context names a file (directory/name) that the session later reads or edits. 21 sessions touched files after their first prompt.
- Empty first prompts of the continuation block are the 10 sessions that were the first in their project.
- In 14 of 24 sessions, another session of the same project had been active within 30 minutes of the chosen one (parallel worktrees and agents). The block says so in one line instead of guessing between them.

**Reading.** Search on the first prompt did not bring back the work being continued in any condition; scoping the search to the project removed the cross-project text but not this gap. The continuation block alone carried the measured benefit at 1,400 tokens. Samples are small (8 of 9 has a 95% interval of 56–98%), and the file measures are proxies for usefulness, not answer accuracy.

## Live observation

In the session that built this, the gate attached new context on 4 later prompts (budget 2000), and all 4 were unrelated. Words such as "release", "test", "single", and "근데" matched other projects. This is anecdotal (n = 4). It fits the 47.5% `irrelevant` rate of strong matches in section 1.

## Recommendation

1. **Use ALC, not Hindsight.** In the controlled multi-turn comparison, ALC with 0.6.2 defaults beats Hindsight's default hook: 78.7% vs 66.7%, Holm p = 0.0008 (0.6.0: 75.7%, p = 0.014). Every-prompt ALC beats Hindsight by more: 79.7% vs 66.7%, p = 0.0002. The same holds on the 40 questions from migrated history: 85.0% vs 67.5% at 8k. On single-turn LongMemEval with the same reader, the two are close: 89.2% vs 90.6%. ALC needs no LLM to store. Hindsight runs an LLM on every retain.
2. **Default: 0.6.2 (`firstPromptOnly` on, `laterMinWeight` 10, `laterBudget` 8000, the new reminder).** It is within 1.0 point of every-prompt recall on LoCoMo (78.7% vs 79.7%, p = 0.74) and 92.0% vs 93.8% on gated LongMemEval questions. It reads about 44% fewer input tokens on later turns (45,026 vs 80,070), and it attaches about 72% fewer characters in real sessions. Do not go back to 2k: 2k is significantly worse than every-prompt recall (p = 0.0036).
3. **If accuracy matters more than context size, use every-prompt recall.** Set `"recall": {"firstPromptOnly": false}` or pass `--every-prompt`. It has the best point estimate in every benchmark here, at about 1.8 times the input tokens of 0.6.0 on later turns. For long sessions, it attaches about 3.5 times as much over 14 days (51.9M vs 14.8M characters).
4. **Next improvements, which are not measured yet:**
   - The reminder path still trails every-prompt recall slightly (73.6% vs 76.1%).
   - Scale the gate with bank size.
   - Multi-hop lists across sessions: Hindsight's extracted facts still lead (60.8% vs 49.0%, n.s.). Query expansion from the first-pass hits (RM3, no LLM) did not help: evidence coverage 47.5% → 47.9% for multi-hop and lower for other categories, so it was not shipped. 30.7% of multi-hop evidence turns share no word with the question; only meaning-level memory closes that gap.
   - The reminder fix is measured on English LoCoMo only. Its effect on Korean and code sessions is not measured yet; watch `logs/` telemetry and real sessions.

## Known limits

- **Reminder path:** when the gate does not attach, accuracy drops (LoCoMo 66.9% vs 73.1%; LongMemEval 64.0% vs 88.3%). In a conversation, the model seldom searches by itself.
- **Gate scale:** the gate is an absolute weight, so it depends on bank size. Small banks rarely pass it, and long prompts pass it more easily.
- **Lexical only:** the same meaning in other words scores 0.
- **Judges and samples:** each condition has one judge run, and the samples are 120 to 500 questions. Real-session data comes from one user.
- **Compaction:** after compaction the session id stays the same, so the full first-prompt recall does not run again.
