# Session-aware auto-recall: all evaluations

This page collects every evaluation behind the auto-recall changes in 0.5.0 and 0.6.0. Each section names the script and the result file, so each number can be checked.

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

## Live observation

In the session that built this, the gate attached new context on 4 later prompts (budget 2000), and all 4 were unrelated. Words such as "release", "test", "single", and "근데" matched other projects. This is anecdotal (n = 4). It fits the 47.5% `irrelevant` rate of strong matches in section 1.

## Known limits

- **Reminder path:** when the gate does not attach, accuracy drops (LoCoMo 66.9% vs 73.1%; LongMemEval 64.0% vs 88.3%). In a conversation, the model seldom searches by itself.
- **Gate scale:** the gate is an absolute weight, so it depends on bank size. Small banks rarely pass it, and long prompts pass it more easily.
- **Lexical only:** the same meaning in other words scores 0.
- **Judges and samples:** each condition has one judge run, and the samples are 120 to 500 questions. Real-session data comes from one user.
- **Compaction:** after compaction the session id stays the same, so the full first-prompt recall does not run again.
