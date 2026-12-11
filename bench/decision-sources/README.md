# Decision sources and command recovery

Version 0.8.4 connects an automatically captured Claude Code choice, plan approval or tool rejection to its original stored user turn. An agent can open the decision with `context_history`, then request the cited event and its neighboring turns with `context_read`. This matters when several decisions share a title and the same short answer.

## Original conversations

| Paired check | cskwork v0.8.3 | kimseungdae v0.9.3 | cskwork v0.8.4 |
|---|---:|---:|---:|
| Supported choices captured from 13 real sessions | 25/25 | 25/25 | 25/25 |
| Correct original user event linked and independently read over stdio MCP | 0/25 | 0/25 | 25/25 |
| Links to a different event | 0 | 0 | 0 |
| Correct source on public question, approval and rejection fixtures | 0/9 | 0/9 | 9/9 |
| Extra confirmations produced by 12 public non-decisions | 12 | 12 | 0 |

We selected every recoverable original session referenced by the two local banks' 20 existing transcript-origin items before changing the code. The field replay kept the question-tool calls and their corresponding result records from those sessions. The structured answer objects independently established the expected text, session and UTC timestamp for 25 distinct choices. Both baseline builds stored the decisions without event IDs. On the candidate every decision cited exactly one expected user event and MCP returned its stored text. All private records stayed on the device. The field set contained selections from a question tool. Plan approvals and explicit tool rejections were tested with public fixtures.

In a separate check we copied the two **existing** databases and ran source repair against the full original transcripts. Of their 20 already-stored choices, one bank gained 14 correct links and the other gained six. The second invocation added zero. Existing links survived, the hashes of all events, operations and state items stayed identical, and the repair created no cursor files. The previous provenance audit had also counted 127 uncited confirmed items in the project bank. All 127 had document-migration creation reasons. They supply no verified original user event for this repair.

## What a live agent could recover

The public agent was Claude Haiku 5.5. Both builds received the same prompts and had the same eight-turn limit. The command runner executed only exact allowlisted npm scripts in a generated, isolated repository. It compared the actual output receipt and the original UTC confirmation date.

| Task | v0.8.3 | v0.8.4 |
|---|---:|---:|
| Record a distinctively named decision with correct value, date and original evidence | 12/12 | 12/12 |
| Decline to save an unsupported decision | 4/4 | 4/4 |
| Recover and run the correct command for an identically worded decision, run A | 0/12 | 12/12 |
| Same 12 cases, fresh model calls, run B | 0/12 | 12/12 |
| Report UNKNOWN on four unsupported same-title tasks, each run | 4/4 | 4/4 |
| Incorrect commands executed, each scored run | 0 | 0 |

The same-title panel was added after the distinct-name panel reached ceiling. Each bank had eight sessions with the same decision title and answer. The user note immediately preceding each choice named a different smoke command. Raw events and state items were inserted in independently shuffled orders. The question named the decision ID. The answer required the command and its original date. The agent had memory history, read, recall and state tools. With the direct citation it could reopen the right session. The parent abstained on all twelve supported cases in each scored run.

These are repeated measurements of the same synthetic cases. They demonstrate recovery of a specific command through its decision record. The narrower field replay measures source identity. General chat accuracy and new Codex automatic decision capture were outside these measurements.

The scored protocol takes the first answer line. A line of `UNKNOWN` followed by an explanation abstains. Only an answer line formatted as `npm run <script> | YYYY-MM-DD` can execute a script. We discarded a pilot whose grader could treat an example in explanatory prose as an action. Run A re-executed the retained model responses with the corrected parser. Run B used fresh prompts and the same parser.

## How the link is chosen

The importer carries the user response that produced the decision through parsing, event storage and operation creation. The lookup checks the bank, session, UTC time, user role and stored payload chunks. It recognizes the stored representation after ingestion cleanup. For plan approvals the stored user event is the normalized approval marker. Its neighboring agent turn contains the plan when present.

For an older decision the importer also checks its creation operation, origin hash, title and body. It adds a missing link only for a unique occurrence with unambiguous stored events. Existing links and prior decision status are preserved. An ordinary tool result quoting someone, an unsuccessful question or an empty selection supplies no new confirmation. Twelve pre-existing false confirmations in the synthetic legacy fixture remained uncited after repair.

Normal transcript import attaches sources as decisions arrive. To revisit an existing bank using its original Claude Code transcript, this command only fills missing links and leaves its import cursor in place.

```sh
node bin/alc.mjs import-transcript --bank my-project --file /path/to/session.jsonl --sources-only
```

For a manual decision based on an already recorded utterance, pass its event ID in the appropriate operation's `events` array. A new utterance can be supplied as `event`. A document import alone cannot establish which user turn authorized a decision.

## Reproduction

Use Node 22.13 or newer and Python 3. The deterministic fixture requires no model. Use the candidate's same script against each checkout.

```sh
python3 bench/decision-sources/replay.py /path/to/v0.8.3
python3 bench/decision-sources/replay.py /path/to/v0.8.4
python3 bench/decision-sources/replay.py /path/to/v0.8.4 --from-checkout /path/to/v0.8.3
```

The two live-agent commands require an authenticated Claude CLI and npm. Choose fresh result directories for independent repetitions.

```sh
python3 bench/decision-sources/agent-eval.py /path/to/v0.8.3 /path/to/v0.8.4 distinct-results
python3 bench/decision-sources/recover-actions.py /path/to/v0.8.3 /path/to/v0.8.4 action-results
```

Two simultaneous imports also produced exactly 76 distinct sourced decisions. A long user answer crossing a chunk boundary at an emoji was recovered in two chunks. The full Node suite passed 178/178. [Aggregate measurements and public per-case receipts](https://github.com/cskwork/agent-longterm-context/releases/download/v0.8.4/decision-sources-v0.8.4.zip)
