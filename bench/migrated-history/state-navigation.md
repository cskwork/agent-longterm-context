# Finding a previously recorded coding decision

An observed failure in 0.8.0 motivated this evaluation. A request named a repository in plain English and asked about recent usage and a release. The state item documenting that repository appeared fourth. A different project's release appeared first. In 0.8.1 the intended item appeared first.

## Paired retrieval results

Both builds used one frozen local bank with 322 state items and 150,470 events. The raw bank, prompts, answers and project identifiers stayed local.

| Held-out metric | v0.8.0 | v0.8.1 |
|---|---:|---:|
| Matching state item in first position | 11/33 | 21/33 |
| Matching state item in first three | 18/33 | 27/33 |
| Matching state item in first ten | 28/33 | 29/33 |
| Mean reciprocal rank, first 30 candidates | 0.498 | 0.738 |
| All required literal groups present in rendered context, separate 61-question check | 59/61 | 59/61 |
| LongMemEval-S answerable questions with every gold event ID visible, focus 4k | 376/470 | 376/470 |
| Same public questions, focus 8k | 424/470 | 424/470 |

At rank one, 11 held-out questions gained a hit and one lost a hit. At rank three, nine gained a hit and none lost one. At rank ten, two gained a hit and one lost a hit. All 470 public questions kept the same evidence-complete verdict at each budget.

## What counts as a hit

The local navigation check uses historical single-line user requests containing one code identifier found in an active state title. The identifier can be a ticket key, hyphenated name, snake_case name or camelCase symbol. A hit requires an item with the same identifier in its title. This measures lookup of a named entity in a current snapshot. It can miss relevant body-only memories and can count an on-topic title that gives an incomplete answer.

The runner chooses one prompt per identifier by SHA-256 order and assigns every fourth identifier by hash order to development. The remaining 33 identifiers were held out. The 11 development cases moved from 1 to 5 first-position hits. The motivating request was checked separately. Ranks beyond 30 and missing results contribute zero to reciprocal rank.

The 61-question control uses the answerable portion of a pre-existing 69-question coding set. It checks whether at least one alternative from each required literal group appears below the query header in the 4k focus output. Eight unanswerable questions have no required literals and are excluded from this metric. LongMemEval-S uses the repository's public retrieval runner. These scores measure evidence retrieval. Generated-answer accuracy and abstention require separate grading.

## Reproduce

Run the same harness with a frozen SQLite snapshot and two checkouts. The harness opens the snapshot read-only, builds a temporary database for each run, and prints aggregate counts. Results depend on the bank.

```sh
node bench/migrated-history/state-navigation.mjs /path/to/snapshot.db /path/to/v0.8.0
node bench/migrated-history/state-navigation.mjs /path/to/snapshot.db /path/to/v0.8.1
```

From each checkout, run the official control on the same public dataset.

```sh
node bench/longmemeval/retrieval.mjs --data longmemeval_s_cleaned.json --ledger focus --budgets 4000,8000 --out results.jsonl
```

Two synthetic regressions also run in the default test suite. One gives an unrelated release summary more matching words than the named repository. The other limits a follow-up prompt's budget and asks again for an omitted decision.
