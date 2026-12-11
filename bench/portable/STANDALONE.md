# Reproduce the memory evaluation

Extract the entire archive, open a terminal in this directory and run the following command with an official Node 22 LTS build from 22.16 onward or Node 24 LTS. The evaluation needs Node's built-in SQLite FTS5. It works offline.

The run checks the bundled files, evaluates both memory engines, re-scores recorded model replies and verifies the reference fingerprint. It writes the verdict for each question to `report.json`.

```sh
node run.mjs --out report.json
```

To try a different reader, export the public prompts, submit them to your reader, then score its predictions.

```sh
node run.mjs --export prompts.jsonl
node run.mjs --predictions my-answers.jsonl --out my-report.json
```

The prediction format and full-dataset instructions are in the [evaluation guide](candidate/bench/portable/README.md). From this directory the optional live reader is `candidate/bench/portable/read.mjs`. To score a separately downloaded full dataset, use `node run.mjs --full-data /path/to/longmemeval_s_cleaned.json --out full.json`.

[Measured results](candidate/bench/portable/RESULTS.md) · [Scoring protocol](candidate/bench/portable/PROTOCOL.md) · [Dataset sources and licenses](candidate/bench/portable/sources/NOTICE.md)
