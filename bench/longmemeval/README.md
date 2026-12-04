# LongMemEval benchmark

This runner evaluates agent-longterm-context on [LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025). The results are summarized in the main [README](../../README.md#benchmark-longmemeval-s-pilot).

## Method

For each question:

1. **Store.** Every turn of every haystack session goes into a fresh bank as a raw event. Its timestamp is the session date, so search hits show dates. Turns longer than 20,000 characters are split into consecutive events, so nothing is dropped. No LLM is called.
2. **Answer (`--mode alc`).** `claude -p` runs with no built-in tools, no user or project settings, no CLAUDE.md, and an empty working directory. It has exactly one tool, `context_recall` from this repo's MCP server, and decides its own queries. Limits: `--max-turns 12` and `--max-budget-usd 0.5`. If either limit is hit, the question is scored **wrong** without asking the judge.
3. **Answer (`--mode full`).** The same model gets every session in the prompt (the long-context baseline).
4. **Judge.** The judge uses the official LongMemEval yes/no prompts, copied verbatim into [judge.mjs](judge.mjs). Only the judge model differs from the paper: the paper used GPT-4o.

`sample.mjs` picks a seeded, stratified sample. Each question type, including the abstention (`_abs`) questions, keeps its share of the 500.

## Run it

Requirements: Node 22.13+, and the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) logged in (a subscription or `ANTHROPIC_API_KEY`).

```sh
# data: ~277 MB
curl -L -o longmemeval_s_cleaned.json \
  https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json

node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s50-alc  --n 50 --mode alc
node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out runs/s50-full --n 50 --mode full
node bench/longmemeval/report.mjs runs/s50-alc/results.jsonl runs/s50-full/results.jsonl
```

Results are appended to `results.jsonl`, one line per question. Rerunning the same command retries only the questions that are missing. Use `--n 500` for the full set, and `--model` / `--judge-model` to change models.

## Published runs

| File | Mode | Answer / judge model | Questions | Accuracy |
|---|---|---|---|---|
| [results/s50-alc-sonnet-5-5.jsonl](results/s50-alc-sonnet-5-5.jsonl) | alc (recall only) | claude-sonnet-5-5 / claude-sonnet-5-5 | 50 (seed 1) | 84.0% |
| [results/s50-full-sonnet-5-5.jsonl](results/s50-full-sonnet-5-5.jsonl) | full history | claude-sonnet-5-5 / claude-sonnet-5-5 | 50 (seed 1) | 94.0% |
| [results/s50-alc-haiku-5-5.jsonl](results/s50-alc-haiku-5-5.jsonl) | alc (recall only) | claude-haiku-5-5 / claude-sonnet-5-5 | 50 (seed 1) | 68.0% |
| [results/s50-full-haiku-5-5.jsonl](results/s50-full-haiku-5-5.jsonl) | full history | claude-haiku-5-5 / claude-sonnet-5-5 | 50 (seed 1) | 92.0% |

Every line holds the question, the gold answer, the model's full answer, the verdict, tokens, turns, latency, and cost, so each score can be checked by hand. Run date: 2026-12-04.

With Sonnet, both modes scored the same on 43 questions. alc missed 6 that full got right, and full missed 1 that alc got right (an abstention question). Half of the alc misses happened because the hit snippet (~140 characters) cut off the answer.
