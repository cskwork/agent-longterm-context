# LoCoMo multi-turn benchmark

[LoCoMo](https://github.com/snap-research/locomo) has 10 long conversations between two people. Each conversation has about 19 sessions and 105 to 260 questions. This runner uses LoCoMo to measure auto-recall inside a chat session, which LongMemEval (one question per bank) cannot show.

## Method

1. **Store.** Each conversation goes into its own bank, one event per message (`Speaker: text`, with photo captions). The timestamp of each event is its session date. "Today" is one day after the last session.
2. **Sessions.** The non-adversarial questions (categories 1 to 4, 1,540 in all) are shuffled with a seed. The runner takes `--sessions-per-conv` chunks of `--turns` questions per conversation. One chunk is one Claude session: the first question starts it with `--session-id`, and the next ones continue it with `--resume`.
3. **Hook.** Before each question, the real `alc auto-recall --session <sim session>` runs with `--budget`, `--ledger focus`, and the condition flags. Its output goes under the question, as the `UserPromptSubmit` hook does. The model also has `context_recall` and `context_read`.
4. **Judge.** A Sonnet yes/no judge compares the answer with the gold answer.

| Condition | Flags |
|---|---|
| `every` | `--every-prompt` (full recall on every prompt) |
| `later2k` | `--later-budget 2000` (0.5.0 defaults) |
| `later8k` | `--later-budget 8000` (0.6.0 defaults) |

## Run it

```sh
curl -L -O https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json
node bench/locomo/run.mjs --data locomo10.json --out runs/locomo --conditions every,later2k,later8k \
  --sessions-per-conv 2 --turns 10 --model claude-haiku-5-5 --concurrency 6
```

A session that stopped part way runs again from the start on a rerun. When you read a results file, keep the last row per `(cond, sim, turn)`.

## Results

See [../session-recall/README.md](../session-recall/README.md#3-locomo-real-multi-turn-sessions). The file is [results/multiturn-20x10-haiku-5-5.jsonl](results/multiturn-20x10-haiku-5-5.jsonl): 600 rows, 200 questions × 3 conditions, from 2026-12-08.
