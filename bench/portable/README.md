# Portable memory evaluation

Run the published evaluation with an official Node 22 LTS build from 22.16 onward or Node 24 LTS. Both memory engines and the BM25 comparison use built-in SQLite FTS5. Extract the standalone release archive, change into its directory, and run the following command. The archive includes both engines, fixtures, scorer, licenses and frozen reader outputs. It works offline.

```sh
node run.mjs --out report.json
```

From a source checkout or an unpacked npm package, this command evaluates that checkout. Set `--baseline` and `--candidate` to compare two implementations. A non-default `--seed` changes the coding decision fixture.

```sh
npm run eval:portable -- --out report.json
node bench/portable/run.mjs --baseline ../v0.8.3 --candidate . --seed 91007 --out alternate.json
```

The report records input hashes, the evaluator and implementation source hashes, Node/SQLite/OS, row-level expected and observed results, paired gains and losses, and elapsed time. The semantic fingerprint covers scored observations and arm identities. Time, processor and operating-system labels are recorded separately. Use `--expect <fingerprint>` to make a changed result exit unsuccessfully.

CI compares the results from each platform to the reviewed fingerprint in [reference.sha256](reference.sha256). When changing an engine or the evaluation, review the per-question differences before updating that reference.

## Use another reader

Export the 70 held-out public inputs. Each JSONL object contains `id`, `inputHash`, `system` and `prompt`. Send only the last two fields to your reader. Write one JSONL prediction for each case, retaining its ID and input hash. A PR/file selection is an answer object and an explicit abstention is JSON null.

```json
{"id":"<input id>","inputHash":"<input hash>","answer":{"pr":123,"path":"src/flask/app.py"}}
{"id":"<another id>","inputHash":"<its hash>","answer":null}
```

```sh
node bench/portable/run.mjs --export prompts.jsonl
node bench/portable/run.mjs --predictions my-answers.jsonl --out my-report.json
```

The optional live runner supports an authenticated Claude CLI and a supplied OpenAI-compatible chat-completion endpoint. Fresh inference needs the chosen provider. The scorer checks duplicate, unknown and stale IDs, keeps missing or malformed rows in the denominator, and binds predictions to the presented records. A new output filename starts a fresh live run.

```sh
node bench/portable/read.mjs --provider claude --model claude-haiku-5-5 --input prompts.jsonl --out fresh.jsonl
node bench/portable/read.mjs --provider openai-compatible --url http://127.0.0.1:11434/v1/chat/completions --model qwen2.5:1.5b --input prompts.jsonl --out local.jsonl
```

## Full public conversation panel

The offline default contains a balanced 48-question subset. To run all 470 answerable questions, supply the pinned LongMemEval-S file. The runner verifies its contents and streams it. [Pinned dataset download](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_s_cleaned.json)

```sh
node bench/portable/run.mjs --baseline ../v0.8.3 --full-data /path/to/longmemeval_s_cleaned.json --out full.json
```

[Protocol and limitations](PROTOCOL.md) · [Data provenance and licenses](sources/NOTICE.md)

[Measured results](RESULTS.md) · [Download the standalone kit](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.5/portable-eval-v0.8.5.zip)
