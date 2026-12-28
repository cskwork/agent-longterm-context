# Changelog

## 0.10.12 · 2026-12-28

Faster `auto-recall` on large banks and lock-free concurrent reads during WAL writes, with byte-identical recall output.

- **Lock-free read-only `Store.open` (`src/store.mjs`).** Checks `PRAGMA journal_mode`, `PRAGMA user_version`, and auxiliary table/index/column/normalization readiness read-only before opening a `BEGIN IMMEDIATE` write transaction. Already-migrated WAL banks no longer acquire write locks on read-only opens, so `UserPromptSubmit` `auto-recall` runs concurrently alongside active `Stop` (`import-transcript`) writes instead of waiting up to 5s or returning `incomplete: 'busy'`. Exclusive locks (e.g. `VACUUM`) still return the safe incomplete notice without writing the session marker.
- **Covering-index project scope and per-recall cache (`src/store.mjs`).** Pure project-scoped `searchPassages` (`projectScope: 'prefer'` local pass) now filters `pass_words`/`pass_ko` via `+o.event_id IN (SELECT e.id FROM events e WHERE e.session IN (SELECT session FROM session_meta WHERE project = ?))`, staying inside covering indexes (`session_meta_project` → `events_session` → `occurrence_passage`) instead of reading the full `events` table per FTS match (warm 93–112ms → 21–24ms; eliminates cold-cache full-table page faults). Multiple `searchPassages` passes inside a single `recall()` share a per-call cache for passage count, term `df`, fetched passage rows (preserving `id ASC` order), and checked `INTERSECT` candidates.
- **Streaming `stripTemplateLines` (`src/store.mjs`).** Uses `ORDER BY w.rowid DESC` so FTS5 streams postings directly in reverse rowid order without a temp B-tree sort (e.g. 467.6ms → 0.3ms per common-term query), deduplicates repeated FTS probes, reads candidate events in batches of 64, indexes active head tokens with a `Map`, and skips remaining candidate reads once a prompt line reaches `TEMPLATE_MIN_REPEATS` full-length matches.
- **Lazy session expansion and budget-aware `packFocus` (`src/store.mjs`, `src/ledger.mjs`, `src/tools.mjs`, `bin/alc.mjs`).** `auto-recall` requests `lazySessions: true` so unrendered sessions beyond the token budget do not eagerly query all turns (`SELECT * FROM events WHERE session = ?`). `packFocus` caches flattened event text, checks exact single-hit minimum level costs (`level 0/1/2`) and `seenSigs` before materializing omitted sessions, and avoids cloning unrelated lazy sessions when filtering continuation or already-attached hits.
- **Faster precision gate (`src/recall-gate.mjs`, `bin/alc.mjs`).** Hoists `TextEncoder`/`TextDecoder`/Porter step-4 rules, adds an ASCII fast path in `foldToken`, pre-stems query terms with a per-call stem cache, and scopes session classification in `auto-recall` (`onlySessions`) to sessions actually present in the rendered block.
- **Measured on a compacted 491.5 MiB bank (155,742 events, 56,354 passages).** Across 15 real prompts (35 to 20,000 chars) in back-to-back A/B runs vs 0.10.11, total recall pipeline dropped 9,218ms → 3,824ms (2.41× faster: `strip` 2.81×, `recall` 2.12×, `render` 2.45×, `gate` 3.22×) with 0/15 output diffs. End-to-end guarded CLI `auto-recall` dropped 681–1,304ms → 209–678ms (2–3× faster) with identical output lengths.
- **Checks.** 284 tests (4 new + 3 updated covering WAL concurrent reads, exclusive-lock fallback, batched template reads, lazy-session differential budget-sweep + SQL spy against the eager zero-shortcut oracle, cross-session continuation citations, and `onlySessions` gate parity). Portable evaluation reference updated for 0.10.12 with bit-for-bit identical scores on all 344 scored rows and 420 reader results.

## 0.10.11 · 2026-12-28

Faster incremental transcript imports, smaller FTS5 indexes, Codex recall timeout protection, Windows installer path fixes, and automatic housekeeping.

- **Byte-offset incremental cursor (`import-transcript`).** Cursors now record a v2 checkpoint (`offset`, head/mid/tail 64 KiB boundary `sample` hash covering 100% of files up to 192 KiB, and bounded parser/artifact state with resolved tool calls pruned). Normal Stop-hook appends seek directly to `offset` instead of re-reading from byte 0, cutting incremental runs on a real 707 MiB transcript from 1.03s to 50ms total process time (cursor size 6.5 KiB). Any file shrink, boundary mismatch, format change, `sourcesOnly` repair, `autoState` false-to-true switch, v1 cursor, or cap overflow falls back cleanly to a full streaming scan. Verified with 0 diffs against 0.10.10 across 10 real Claude and Codex transcripts over 4-step incremental imports.
- **External-content and contentless FTS5 (`store.mjs`, `archive.mjs`).** New banks create `events_fts` with `content='events', content_rowid='id'`, `events_words` with `content=''`, and `pass_words`/`pass_ko` with `content='', contentless_delete=1` (staying on schema 4 with no breaking format change), and skip redundant FTS rewrites when an identical duplicate passage updates `dup_count`. `node bin/archive.mjs --compact` now compacts all four FTS5 tables on existing banks in small batches with atomic swap (plus optional `--vacuum`). On a copy of a real 353.3 MiB bank, `--compact --vacuum` reduced size to 225.8 MiB (-36.1%) in 11.1s; `retention-eval --compact` passed 320/320 identical rows against 0.10.10.
- **Codex recall timeout guard (`--hook-json`).** Codex `UserPromptSubmit` hooks (`auto-recall --hook-json` without `--log`) now run search in a guarded child process with `ALC_CODEX_RECALL_MS` (default 10000ms, 0 disables, 1–60000), returning a JSON incomplete notice without marking the session recalled on timeout or SQLite lock busy so the next prompt retries. `ALC_CLAUDE_RECALL_MS` remains independent for Claude hooks. `tools/install-harnesses.sh` upgrades the exact 15s Codex hook entry to 30s while keeping custom commands and timeouts.
- **Windows Git Bash installer (`tools/install-harnesses.sh`).** Resolves `REPO` and JSON paths through `cygpath -m` when running under MSYS/Git Bash, detects `python3` or `python`, reads `package.json` via `process.argv[1]`, and compares canonical symlink targets so `install-harnesses.sh` runs cleanly on Windows.
- **Automatic housekeeping (`src/housekeep.mjs`, `bin/alc.mjs`, `bin/maintain.mjs`).** Telemetry logs (`logs/*.jsonl`) automatically trim atomically on line boundaries to ~2 MiB once they exceed 5 MiB. Daily maintenance (`bin/maintain.mjs`) also removes >30-day-old transcript cursors whose source JSONL no longer exists (preserving live and `opencode-*` cursors) and >30-day-old session recall markers.
- **Checks.** 280 tests (6 new covering all five changes). Portable evaluation reference updated for 0.10.11 with bit-for-bit identical scores on all 344 scored rows and 420 reader results.

## 0.10.10 · 2026-12-28

`import-transcript` (Stop hook) no longer crashes on transcripts larger than 512 MiB.

- **Problem.** `importTranscript` read the entire JSONL file into one string with `fs.readFileSync(file, 'utf8')`, joined lines again to hash the cursor prefix, and held every parsed line object in memory. Once a session transcript crossed V8's maximum string length (`0x1fffffe8` characters, ~512 MiB), every Stop hook failed with `ERR_STRING_TOO_LONG: Cannot create a string longer than 0x1fffffe8 characters`.
- **Fix.** `importTranscript` now streams the file in 1 MiB chunks (`scanJsonl`) over a single file descriptor, hashes line prefixes incrementally with SHA-1 (producing the same digest as `parts.slice(0, n).join('\n')`), and feeds Claude/Codex parsers and artifact extraction one line at a time without holding the full file or all parsed records in memory. Single lines exceeding `buffer.constants.MAX_STRING_LENGTH` are skipped for JSON parsing while still preserving line count and prefix hash, and `essentials()` runs in linear time instead of slicing per agent turn.
- **Unchanged.** Cursor format, stored events, session metadata, artifacts, decision capture, and `--sources-only` repair match 0.10.9 identically. Verified with zero diffs across 29 real Claude and Codex transcripts (up to 326.6 MiB, full and multi-step incremental imports). No bank migration or hook config change is required.
- **Checks.** 274 tests (3 new, including a 514 MiB `> 0x1fffffe8` end-to-end test that fails on 0.10.9 with `ERR_STRING_TOO_LONG` and passes now). On a real 707 MiB Claude transcript (741,539,322 bytes, 70,407 lines) that crashed 0.10.9, full import completes in 1.69s (154 MiB peak RSS, 239 events added) and incremental re-import completes in 1.03s (159 MiB peak RSS). Portable evaluation reference updated for 0.10.10 with identical scores on all 344 scored rows and 420 reader results.

## 0.10.9 · 2026-12-26

Claude Code can now tell when automatic recall did not finish and can retry on the next prompt.

- The standard Claude UserPromptSubmit hook runs search in a separate process. After 10 seconds or a SQLite lock failure it returns a short notice pointing to context_state and context_recall. Only a complete result updates the list of memories already shown. If telemetry is on, the incomplete record contains timing, lengths and a reason, with no prompt or recalled text.
- Project selection now runs before reading full session histories. Ranking still uses the same hits. Six read-only comparisons with 0.10.8 returned identical results and opened 427 histories instead of 551. Elapsed times varied under load.
- Run `bash tools/install-harnesses.sh --dry-run` before `bash tools/install-harnesses.sh`. The installer gives the standard Claude hook 30 seconds, including startup. It upgrades the exact 15-second entry for this checkout and retains custom commands and timeouts. JSON settings keep their file permissions.
- `ALC_CLAUDE_RECALL_MS` sets the internal time limit in milliseconds, from 1 to 60000. Zero disables the limit. Keep it below the external hook timeout to allow for startup. Explicit `--log`, `--prompt`, and `--hook-json` calls retain their existing behavior. No bank migration is required.
- The portable evaluation reference now identifies 0.10.9. All 344 scored rows and 420 reader results match both the recorded 0.9.0 release and 0.10.8. The Windows snapshot tests now close open database handles before cleaning up their temporary banks.

## 0.10.8 · 2026-12-23

A long question no longer loses the whole automatic recall, and no longer takes most of a minute.

- **Problem.** The first line of a recall block repeated the question and every search word. With a long prompt (a pasted brief or plan) that line alone was larger than the budget, so the block failed with `budget N 이 머리말조차 담지 못함` and the hook printed nothing: no previous session, no confirmed rules, no hits. The maintainer's two machines logged 219 such failures from 2026-12-21 to 12-23. In blocks that did print, the line took up to 7,525 characters and 27% of all recall text on the worst day of one machine.
- **Problem.** Taking repeated template lines out of the question compared each of its first 60 lines with up to 200 earlier messages, and read and tokenised every message again for each line. With 50,000-character briefs in a 725 MB bank this step used 23.0 of 24.6 seconds, past the 15-second hook limit.
- **Fix.** The line holds at most 80 characters of the question and 80 of the search words, 24 each when the budget is small, and neither when even that does not fit. The question is already in the conversation. The template step takes the earlier messages one at a time, compares each with all prompt lines that name it, and keeps only the lengths; it tokenises a line in full only when the first words overlap. The result is the same.
- **Unchanged.** Ranking and gates. When 1,000 or more tokens are left for the recall block, the line stays as it was if the question and the joined search words each fit in 80 characters, apart from line breaks and repeated spaces.
- **Known limit.** Below a budget of about 500, `context_recall` can still print more than its budget: the fixed heading of the source section alone takes about 90 tokens. 0.10.7 does the same for short questions. The hook has this limit too when the previous session and the rules leave little room: at budgets of 1,000 and 1,500 it printed up to 80 tokens more.
- **Checks.** 266 tests (4 new; three of them fail on 0.10.7). On one machine 24 prompts that had failed were replayed: budget failures 6 on 0.10.7, 0 now (the other 18 are machine prompts, which 0.10.7 already skips). On the other, 16 of 16 failed prompts (36,000 to 52,000 characters) now return recall text in 4.3 to 11.3 seconds under a load of 35 on 10 cores; the template step alone went from 29.1 to 1.6 seconds with the same result.

## 0.10.7 · 2026-12-21

Subagent reports no longer trigger auto-recall on the live hook. The 0.10.4 rule matched only the transcript form of the report.

- **Problem.** 0.10.4 skipped Claude Code subagent reports and cross-session messages only when they began with `Another Claude session sent a message:`. That sentence appears in the transcript, but the `prompt` of the UserPromptSubmit hook payload starts directly with `<agent-message from="…">`. So every report still got a recall block (about 1–2k characters each in the maintainer's sessions). A real hand-back without its first line printed a full `# 회상` block on 0.10.6 and prints nothing now.
- **Fix.** A prompt is a machine prompt when, after trimming, it starts with `<agent-message` or `<cross-session-message`, optionally after `Another Claude session sent a message:` or `Another Claude session sent a message while you were working:`. `<task-notification` is matched the same way (a tag with attributes also counts). The rule is anchored at the start: a typed prompt that quotes the tag later still gets recall.
- **Unchanged.** On the 53 replayed prompts, which include no machine prompts, output is byte-identical to 0.10.6 with the gate on.
- **Checks.** 262 tests (2 new, 1 extended); the new tests fail on 0.10.6.

## 0.10.6 · 2026-12-21

Gate hints are shown once per session. 0.10.5 listed the same weak titles again on every later prompt.

- **Problem.** In 0.10.4 a weakly matched excerpt that was attached once was recorded in the session marker and never attached again. The 0.10.5 gate removes such units and lists their titles instead, but titles were not recorded, so the same `ev#…`/`#…` titles came back on every later prompt of the session.
- **Fix.** When a gate title `#id` or `ev#id` is printed (first or later prompt, in `Possible matches`, the reminder line or `<memory pointer>`), the session marker gets a `ptr#id` or `ptrev#id` line. Later prompts skip gate titles already recorded, whether units are attached or not. Removed work-trace lines (`work trace <session>`) have no id; they stay display text and never go into the marker. Markers written by 0.10.5 and earlier (event ids and `item#id` only) are read as before; unknown lines are ignored.
- **Unchanged.** With the gate off, or when nothing is weak, output is byte-identical to 0.10.4 on all 53 replayed prompts (first and later, `adaptiveBudget` on and off). Pointers for weak state items that 0.10.4 already listed are not recorded and behave as before.
- **Measured.** On the 53-prompt replay with the gate on, one later prompt changed: a title already shown on its first prompt (`#199`) is no longer repeated, so the five-title line shows the next weak candidate. Attached units, precision (22.0%) and retention (49/49) are the same as 0.10.5.
- **Checks.** 260 tests (3 new; they fail on 0.10.5).

## 0.10.5 · 2026-12-21

Auto-recall leaves out weakly matched memory. Strong matches are attached as before; weak ones are listed by title only.

- **Problem.** Auto-recall attached every state item, session excerpt and work-trace line that matched any prompt word. A common word ("improvement", "workflow") or a Korean verb form ("않나", "진행해서") was enough. On 53 real prompts from the last 14 days (20 sessions, first and later prompts), only 49 of the 253 attached units (19.4%) were relevant to their prompt.
- **Precision gate.** After the recall text is assembled with the usual budget, each unit gets a support score: the sum of the rarity weights `ln(1 + passages / df)` of the prompt's content words that it contains. Content words are prompt words with weight at least `minTermWeight` that are not Korean verb or connective forms. A prompt word that the search checked and found in no passage counts as the rarest word, so names that appear only in state items still count. Words past the 32-term search cap and the pieces of values the search keeps whole (ISO times) do not. Words that only the alias list added (`env` → `환경변수`) never count as the rarest word and weigh at most as much as the prompt word that brought them in. Words are matched by the same Porter stem and accent folding as the passage search (`porter unicode61 remove_diacritics 2`, checked on 234,000 dictionary words), so `falcons migrations` supports a unit that says `falcon migration` and `cafés` matches `cafe`. A unit with support below `minSupport` is removed, together with its source lines. Its title goes into one `Possible matches (weak, not attached): …` line. Confirmed constraints and decisions are never removed on a first prompt, because the confirmed block leaves out items that the search already found. Source lines and session excerpts that hold the source of a kept item stay, even when a weak item shares them. A source line is matched to its items by its `ev#` number, so a line clipped by the budget is handled too. Removed work-trace lines are listed as `work trace <session>`. Version-history and source lines of a weak item whose state line was cut by the budget are removed and listed like the item. A section is removed only when the gate took lines out of it, and its budget note (`(예산 … 생략: …)`) stays; when the gate removes nothing, the text is left as it is. Version-history lines of a removed item and sessionless messages (`▶ ev#N` lines without a session header) are removed the same way. When nothing strong remains on a first prompt, only a short `<memory pointer>` block is attached; it lists the titles and says to call `context_recall` (Hermes: `alc_recall`). If the budget had left out items or sessions, it says the matches were weak or did not fit, and lists strong items that did not fit first. On a later prompt the existing reminder line carries the titles. When a later prompt keeps some units, the titles go into a single `Possible matches` line that is added after the gate, so it stays even when the last section is removed. The budget is still chosen with the 0.10.4 hint line counted. Continuation and confirmed-constraint blocks are unchanged.
- **No backfill.** The budget and the character cap are chosen from the text before the gate, so removed units leave space empty instead of pulling in other memories. When no unit is weak, or the gate is off, the output is byte-identical to 0.10.4 (checked on all 53 replayed prompts, first and later, with `adaptiveBudget` on and off).
- **Thresholds** scale with bank size: `minTermWeight` = 0.24 × ln(1 + passages) and `minSupport` = 0.48 × ln(1 + passages), about 2.5 and 5.0 for 31,000 passages. The gate runs only with the `focus` ledger.
- **Settings.** `recall.gate` in `<ALC_HOME>/config.json`: `true` (default), `false`, or `{"minSupport": n, "minTermWeight": n}` to fix the thresholds. `"on"`/`"off"`, `"true"`/`"false"`, `1`/`0` are read as switches; any other value prints a warning and keeps the default, so it never stops other commands. `ALC_RECALL_GATE=off|on` (also `false|true`, `0|1`) overrides the file; another value prints a warning and is ignored. `auto-recall --no-gate` turns it off for one call and wins over `ALC_RECALL_GATE=on`. Telemetry records `gate_removed`. Existing CLI flags and MCP tools are unchanged; `context_recall` output does not change.
- **Measured** on a copy of the maintainer's banks, with the replayed sessions removed from the search indexes so a prompt cannot find itself. Each prompt was replayed before (0.10.4) and after against the same copy, and every attached unit was labeled relevant or not by hand:

  | | 0.10.4 | 0.10.5 |
  |---|---|---|
  | Attached units | 253 | 223 |
  | Relevant units (precision) | 49 (19.4%) | 49 (22.0%) |
  | Relevant units of 0.10.4 still attached | | 49/49 (100%) |
  | Median characters per prompt | 7,963 | 4,295 |
  | p90 characters per prompt | 9,236 | 9,183 |
  | Total characters, 53 prompts | 268,520 | 250,176 |

  Three later prompts that attached only weak items now get the reminder line instead. Precision is still low: the gate uses word rarity only, and a relevant memory often shares just one ordinary word with the prompt. Stricter thresholds raised precision only a little and started to drop relevant units (minTermWeight 3: 22.6%, 47/49 kept; minSupport 6: 22.1%, 47/49 kept). The thresholds were chosen on the same labeled prompts.
- **Checks.** 257 tests (31 new). `bench/portable` scores are identical to 0.10.4 (click top-1 28/45, flask 24/35, LongMemEval-S complete at 4k 39/48 and 8k 41/48); only the runtime source hash in the fingerprint changes.

## 0.10.4 · 2026-12-19

Auto-recall no longer runs on Claude Code subagent reports or on Herdr and probe prompts, and a new `machinePrompts` setting covers prompts that local tools send.

- **Subagent reports.** Claude Code puts a subagent's final report, or a message from another session, into the session as a user line that starts with `Another Claude session sent a message:`. The auto-recall hook took it for a typed prompt and attached recalled memory to it. In 7 days of transcripts (307 files) this happened 372 times in 25 sessions, and the reports averaged 4,012 characters. These lines are now machine prompts: auto-recall skips them and ledgers leave them out. The transcript import already skipped them, because Claude Code marks them as meta lines.
- **`machinePrompts` setting.** A local tool that sends prompts in place of a person can list their prefixes in `<ALC_HOME>/config.json` as `"machinePrompts": [{"prefix": "…", "kind": "worker"}]`. A user line that starts with a prefix (leading whitespace ignored) is handled like the built-in machine prompts. Auto-recall skips it and the transcript import does not store it. With `kind` (`worker` or `automation`), continuation does not pick a session that starts with the prompt. Sessions imported earlier keep their kind. An invalid entry fails with a `CONFIG` error. The MCP server reads the setting at startup.
- **Herdr and probe prompts.** Herdr orchestrator and worker envelopes (`<hc from=`) and synthetic probe and benchmark prompts (`Reply with exactly: OK`, the LongMemEval reader prompts) are machine prompts. `import-transcript` skips hook sessions that ran in throwaway probe folders under `/tmp` (`ctxprobe`, `cc-measure`, `rv-repo`).
- **Indexing stays fixed.** Passage indexing at write time checks only the built-in machine prompts, so a configured prefix never changes what gets indexed. Copies stored before a prefix was configured stay in the passage index, so a search can still find them. A session ledger leaves them out unless they are the only turns of their session.
- **Order.** `auto-recall` checks the built-in machine prompts first, so they stay silent even when `config.json` is invalid. It then reads `config.json` and checks the configured prefixes.
- **Checked.** The new tests fail on 0.10.3 and pass now. On a real bank, 0.10.3 attached about 10,100 characters of recall to one subagent report and 0.10.4 attaches none. A typed question still gets the same 8,333 characters.

## 0.10.3 · 2026-12-18

The Hermes plugin loads again on Hermes versions without `spawn_context_thread`.

- **Old Hermes.** `integrations/hermes/alc/__init__.py` imported `spawn_context_thread` directly. Hermes v0.20.4 (2026.8.18) does not have it, so the plugin failed with ImportError and Hermes had no ALC memory. The installer copies this file on every sync, so a hand fix on the PC was overwritten. The plugin now falls back to a local function that runs the job in a daemon thread under the caller's contextvars, the same effect for this plugin.
- **Checked** with real imports: Hermes v0.20.4 on Windows (before: ImportError, after: loads), current Hermes on macOS (uses Hermes's own function), and a stand-in old Hermes. The background thread sees the caller's context in all three.

## 0.10.2 · 2026-12-18

`context_read` clips long events faster. Output is byte-identical to 0.10.1.

- **Faster clipping.** The binary search for the longest prefix that fits used to build and measure the whole clipped text at every step. The token estimate is a sum of per-character costs, rounded up, so the search now counts prefix costs once and does arithmetic only. It stops counting where the event text alone exceeds the room. `tokenPrefix` is no longer used and is removed.
- **Measured** (median of 9, one 19,200-character event at budget 4,000): ASCII 5.2 → 0.8 ms, Korean 2.3 → 0.6 ms, code with fence lines 6.1 → 2.0 ms. On 300 real reads from a bank copy, the mean is 0.78 ms at budget 300 and 1.12 ms at budget 4,000 (upstream v0.9.7: 0.78 and 1.10 ms).
- **Same output:** 15,000 random renders (fences, tabs, CRLF, emoji, lone surrogates) and 3,000 real reads gave the same text as 0.10.1. 221 tests.

## 0.10.1 · 2026-12-18

Two output fixes found while reviewing the upstream pull requests kimseungdae/agent-longterm-context#41 and #43. Stored data and the schema do not change.

- **Omission note fits by the real text.** `compose` checked whether the omission note fits by a running sum that adds about one token too many per line. When the per-section note did fit, it still fell back to the total-only note. It now measures the assembled text. `context_state`, `context_recall`, `context_history` and `context_diff` share `compose`. On a copy of the real bank, `context_state` at 47 of 262 budgets (268 to 541) now shows the per-section counts; item lines and every other line are unchanged.
- **`context_read` names unshown requested events.** When the budget cannot hold every requested event, the note now lists their ids (`요청 원문 2건(ev#73837, ev#143489)`). Events are chosen exactly as in 0.10.0. The id list uses only the room left after that, and shortens to `ev#a, ev#b 외 N건`, or to the count alone, so the output stays within the budget. On a copy of the real bank, 546 of 2,400 renders changed only in that note line. Clipping searches a narrower range with `tokenPrefix` (from upstream v0.9.5) and gives the same result.
- Checks: 221 tests. 8,000 fuzz renders (fences, tabs, CRLF, emoji, 7-digit ids, budgets 100 to 4,000): 0 budget overruns, 0 wrong counts or ids, and never fewer requested events than 0.10.0.

## 0.10.0 · 2026-12-17

Three changes ported from upstream kimseungdae/agent-longterm-context. The fork skips 0.9.2–0.9.9 so its version numbers no longer collide with upstream tags.

- **Historical recall (upstream v0.9.5).** Repeated passages now keep every source occurrence. A `focus` search with a date range, project scope or excluded sessions finds the earlier occurrence that fits the scope; before, it returned nothing when only the newest copy was indexed. An older commit hash or ISO time inside a repeated passage is searchable directly. Upstream's 7 occurrence tests failed on 0.9.1 and pass now. On a copy of the maintainer's bank, `until` searches for 3 repeated user messages found the earlier copy 0/3 times before and 3/3 after.
- **Schema 4, one-way.** Opening a schema 3 bank rebuilds the passage index from the original events in one transaction. Events, items, ops and source links are unchanged (same counts and checksums on a copy of a 489 MB bank). The rebuild took 9.4–19.9 s on that copy, which can exceed the 15-second hook timeout. A killed rebuild rolls back and the bank stays at schema 3, so a hook that times out retries on every prompt. Back up the bank, open it once outside a hook (`node bin/alc.mjs state --bank <BANK>`), then restart every MCP client. Older versions cannot open a schema 4 bank; restore the backup to go back. An older MCP server that keeps running fails on writes that store a message.
- **Provenance check for confirmed items (upstream v0.9.3), gated in this fork.** The auto-recall hook (`--log`) and the transcript import mark the user messages they store as trusted (`event_trust`). When the check is on, a confirmed `ADD` or `UPDATE` through `context_apply` (MCP and CLI) needs a source the user typed; otherwise it is stored as `inferred` and the result says so. `CONFIRM` without such a source is refused. Decisions captured by the transcript import (0.8.4) are not checked.
  - **Fork difference:** the check turns on only when the bank holds a trusted user message from the hook (`--log`). Upstream turns it on with any trusted message. The transcript import marks messages only after the turn ends (Stop), so with the import alone a same-turn confirmed write that quotes the user verbatim cannot find its source. Replaying upstream's rule on a copy of the maintainer's bank (hooks without `--log`), 0 of 13 confirmed writes passed and all 13 would have been stored as inferred.
  - Once a bank holds one hook-logged message, the check stays on for every client of that bank. Use `--log` on every client that shares a bank, or on none. New setting `"provenance": "off"` in `<ALC_HOME>/config.json` turns the check off (default `"auto"`); restart the MCP client after changing it.
  - Not marked as trusted: messages stored before 0.10.0, OpenCode-ingested messages, and messages that the Pi and Hermes integrations store with `alc log`. With the check on, confirmed writes from Pi and Hermes in a shared bank are stored as inferred.
- **Faster candidate filtering (upstream v0.9.7).** Two candidate-restricted full-text queries use `INTERSECT` instead of `rowid IN (...)`. This change alone left `auto-recall` output identical for 8 random real prompts on a copy of the maintainer's bank and cut their total time from 5,533 ms to 3,891 ms.
- **Recall output changes.** The schema 4 ranking scores a repeated passage once. On the bank copy, 4 of 10 real prompts gave identical `auto-recall` output; the others showed a different omitted-group count or one swapped session. On LongMemEval-S retrieval (470 questions, `focus`), 0 questions changed: evidence complete 80.0% at 4k and 90.2% at 8k before and after. Mean recall time fell from 9.5 to 4.1 ms per query.
- Not ported: upstream's later-prompt item rules (0.9.0–0.9.1; the fork solved the same problem in 0.8.3), template-line folding (0.9.4), ticket continuation (0.9.6) and tolerant tool input (0.9.7).

## 0.9.1 · 2026-12-15

- `context_state` no longer fails with `INVALID_INPUT` for valid budgets below about 140. The fixed header used about 97 estimated tokens, so `budget` 100 or 120 in a populated bank was rejected although 100–50000 is supported. When the header would take more than half the content room, state now uses a compact header. It keeps the bank, branch, counts and the confirmed/inferred distinction. Long bank and branch names are shortened with `…`.
- Omission notes now count against the budget. A long note is replaced by a total count, and later lines are dropped if needed. The response stays within the requested budget, and the budget is never raised. This also affects small `context_recall`, `context_history` and `context_diff` outputs in which the previous note exceeded the budget.

## 0.9.0 · 2026-12-12

- E28 synthetic preservation against v0.8.5: 320/320 before and after, 64 negatives, FP 0, FN 0, 128/128 cold records restored.

- Opt-in OpenCode 2 ingestion and daily local maintenance. See [maintenance](docs/maintenance.md).
- Added searchable 30/90-day archives, verified snapshots and a retention evaluation.
- Added adaptive recall budgets, idle MCP bank release and aggregate Herdr metrics.

Each release links to its evaluation. Public LongMemEval answer runs include the question, reference answer, generated answer and verdict. [LongMemEval results](bench/longmemeval/results/)

## [0.8.5] — 2026-12-12

- Added a self-contained Node evaluation with frozen public inputs, independent PR/file labels, a BM25 comparator, matched abstention controls, per-case JSON and a checked result fingerprint. Run `npm run eval:portable` from a checkout or `node run.mjs` from the standalone archive.
- Across 80 real Click and Flask issues, the GitHub-linked fix appeared in the first three results for 70. Full LongMemEval-S evidence coverage was 424/470 at 8k. Two actual readers answered the same held-out code questions twice. The report separates correct PR/file selections, unsupported claims, abstentions and malformed output. [Empirical results](bench/portable/RESULTS.md)
- Corrected the Node package requirement for built-in SQLite FTS5 and added the official Node 22.16.0 release to the evaluation matrix.
- `tools/install-harnesses.sh` wires this checkout into Claude Code, Codex, Antigravity CLI (agy), Hermes, Pi and the shared skill links in one idempotent run, with backups and `--dry-run`. Re-run it after `git pull` so the copied Hermes and Pi integrations stay current. agy reads MCP servers from `~/.gemini/config/mcp_config.json`.

## [0.8.4] — 2026-12-12

- Captured Claude Code selections, approvals and rejection feedback now cite the original user event. Existing decisions with a unique matching original can recover missing evidence during import or with `import-transcript --sources-only`.
- On a paired replay of 25 choices from 13 real sessions, correct source readback rose from 0/25 to 25/25. On a same-title coding task a live agent recovered the correct command and date in 12/12 cases, up from 0/12, in each of two runs. The distinct-name task remained at ceiling. [Evaluation](bench/decision-sources/README.md)

## [0.8.3] — 2026-12-12

- Reading a stored event by ID now preserves newlines, tabs, repeated spaces and boundaries. Formatting-sensitive text appears in a fenced block. Truncation notices appear outside it.
- Stdio MCP reproduced 280/400 real stored events before the fix and 400/400 afterward. The reproducible public fixtures went from 2/14 to 14/14. In the generated-file evaluation, correct file behavior increased from 3/12 to 11/12. [Evaluation](bench/coding-values/README.md)
- The first `context_recall` call now asks for the original question plus alternative terms, following kimseungdae v0.9.2. The 430-question replay reproduced 213 → 377 complete first ledgers on paraphrases at 8k. With live agents, correct answers were 18/24 in both fork versions and recall calls fell from 41 to 35. [Upstream comparison](bench/coding-values/README.md#what-changed-upstream)
- Later prompts prefer exact code names and distinct topic words, and show up to three full state records. Generic requests triggered unrelated full records in 0/16 public cases (previously 12/16). All 24 named and natural requests delivered their expected full record. [Follow-up evaluation](bench/coding-values/README.md#follow-up-prompts-in-a-coding-session)

## [0.8.2] — 2026-12-12

- Windows: a `project` given to `context_apply`, `context_state`, `context_recall` or the CLI is now stored and matched in the same form the hooks use (`/` separators, no trailing `/`, lowercase on Windows). Before, an item stamped `C:\Users\me\repo` never matched the hook's `c:/users/me/repo`, so project-scoped confirmed constraints, continuation and project-preferred recall silently dropped it. Banks written by earlier versions are corrected when opened. Windows `npm test`: 3 failures → 0 (168 pass, 4 skipped). macOS and Linux keys are unchanged except backslashes and trailing slashes.

## [0.8.1] — 2026-12-12

- State recall now weighs distinctive terms and title matches when ordering eligible items. Code agents can find the decision for a named repository even when several longer notes share the release vocabulary.
- The auto-recall hook records state items displayed within its output budget. An omitted decision remains available on a later prompt.
- Held-out identifier lookup improved from 11/33 to 21/33 at rank one and from 18/33 to 27/33 in the first three. One previous first-position hit was lost. A separate coding evidence check stayed at 59/61. LongMemEval-S focus evidence completeness stayed at 376/470 at 4k and 424/470 at 8k. [Evaluation and reproduction](bench/migrated-history/state-navigation.md)

## [0.8.0] — 2026-12-09

Domain-specific coding memory overhaul, lightweight noise/error/security hygiene, and empirical LongMemEval-S verification (zero external dependencies, zero LLM calls on write, schema v3 preserved). Full benchmark report: [docs/domain-coding-benchmark.ko.md](docs/domain-coding-benchmark.ko.md).

### Added (Domain-Coding Memory & Hygiene)

- **Identifier, Korean-English compound, and dev alias search (`src/search.mjs`, `src/store.mjs`)**: `expandIndexText()` splits `camelCase`/`PascalCase` identifiers and normalizes symbol terms (`C++` → `cpp`, `C#` → `csharp`, `.env` → `dotenv`); `passageTerms()` preserves Korean-English compounds (`S3버킷`, `Stripe웹훅`, `v2마이그레이션`, `A안`); built-in bilingual coding aliases (`recall.aliases`, extensible via `<ALC_HOME>/aliases.json`). Domain coding recall on 30 queries: 80% → **100%**.
- **Global-bank project scope isolation (`src/store.mjs`, `src/config.mjs`, `bin/alc.mjs`)**: `item_meta.project` and `recall.projectScope` (`"prefer"` default, `"only"`, `"all"`). Cross-project session pollution in a shared global bank dropped **60.5% → 0%**.
- **Automatic confirmed-constraint injection & explicit human decision capture (`bin/alc.mjs`, `src/transcript.mjs`)**: Turn 1 injects active confirmed constraints/decisions (`recall.injectConfirmed`, capped at 400 tokens) regardless of prompt wording; Turn 2+ surfaces matching unseen confirmed items; `import-transcript` idempotently captures `AskUserQuestion` answers, `ExitPlanMode` approvals, and tool-rejection instructions as `confirmed` state items.
- **Session artifact & failed `tool_result` error signatures (`src/transcript.mjs`, `src/store.mjs`, `src/tools.mjs`)**: Edited file paths, key commands, and concise 1–2 line error signatures (<=200 chars, failed tool calls only; passing outputs and user rejections ignored) are stored in `session_meta` and indexed in `session_artifacts_fts`.
- **Universal log/terminal noise sanitizer (`src/sanitize.mjs`)**: Pure-JS pre-ingest cleanup stripping ANSI escape codes, `\r` spinner/progress lines, large Base64/data-URI blobs, and 3+ consecutive identical log lines (`×N`), leaving clean prose and short code lines untouched.
- **Untrusted memory framing & `inferred` staleness badges (`bin/alc.mjs`, `src/store.mjs`, `src/tools.mjs`)**: `<memory hits>` / `<previous session>` and MCP tool descriptions mark recalled text as untrusted historical data rather than new instructions. Active `inferred` items unverified for 30+ days or followed by newer project sessions display `[재확인 필요(...)]` without auto-deleting or touching `confirmed` items.
- **Adaptive later-prompt gate & one-line pointers (`src/store.mjs`, `bin/alc.mjs`)**: `adaptiveLaterMinWeight()` scales the later-prompt threshold by bank size; below-threshold prompts append `Possible matches` pointers inside `<memory reminder>` (`recall.laterMode: "pointers"`).
- **Out-of-the-box coding defaults & GitHub quickstart (`bin/alc.mjs`, `examples/config.json`, `AGENTS.md`, `README.md`, `README.ko.md`, `docs/clients.md`)**: `auto-recall` now defaults `ledger` to `"focus"` (`budget: 8000`, `laterBudget: 8000`, `maxChars: 9500`, `projectScope: "prefer"`, `injectConfirmed: true`, `laterMode: "pointers"`) even without `config.json`, and ships `examples/config.json` plus model recommendations (`gpt-6-luna low` on Codex CLI / `claude-haiku-5-5` default effort on Claude Code).
- **Empirical benchmark report ([docs/domain-coding-benchmark.ko.md](docs/domain-coding-benchmark.ko.md))**:
  - Official LongMemEval-S 470-question retrieval (`33a47e9` vs `v0.8.0`, no LLM): `session` `@4k/6k/8k/16k` identical (**0 regressions**, `@16k 98.1%`); `focus` `@4k` **66.0% → 80.0% (+14.0 pp, McNemar p = 1.3×10⁻¹⁶)**, `@6k` **82.3% → 87.0% (+4.7 pp, p = 4.8×10⁻⁷)**, `@8k` **89.1% → 90.2% (+1.1 pp)**.
  - Official LongMemEval-S 50-question stratified E2E: `focus @6k` improved **80.0% → 86.0%** (Haiku 5.5 + Sonnet 5.5 judge, `0 vs 3`) and **78.0% → 88.0%** (`gpt-6-luna low`, `2 vs 7`); `session @16k` **92.0%** (Haiku 5.5, `anonymous-v1`, p = 0.50 vs official rerun) and **86.0%** (`gpt-6-luna low`, p = 0.73).

### Fixed (Domain-Coding Memory)

- **`packFocus` 4-level shrink fallback (`src/ledger.mjs`)**: Prevents the top-ranked session from being dropped completely under tight budgets (`maxChars=9500` / `4k–6k`).
- **`renderRead` requested-ID priority (`src/tools.mjs`)**: Always preserves requested `asked=true` events before allocating budget to oversized neighbor turns.
- **Pre-`POOL` `since`/`until` filtering (`src/store.mjs`)**: Applies date bounds before candidate cap so recent passages are not crowded out by older high-scoring passages.
- **Incremental cursor tool-state & compaction recovery (`src/transcript.mjs`)**: Restores `toolNames`/`plansShown` across cursor boundaries (`claudeToolState`) and resets session recall markers when a compaction summary (`isCompactSummary`) is imported.
- **Pi/Hermes `--prompt --session` continuation & worktree priority (`bin/alc.mjs`, `src/store.mjs`, `integrations/`)**: Attaches continuation using `cwd` fallback and prefers the current worktree `cwd` among concurrent sessions.

### Changed (Upstream Post-0.7.0 Sync Included in 0.8.0)

- **Later prompts do not search with lines quoted from this session's answers.** When a person pastes part of the agent's earlier answer into a new prompt, those words matched past sessions and passed the later-prompt gate, attaching unrelated memory for text already in the conversation. Lines whose text (markdown marks, link targets and spacing removed; at least 20 characters) appears in one of this session's last 20 agent answers are dropped from the later-prompt query. Agent answers come from the Stop hook (`import-transcript`); without it nothing changes. In the case that showed it (a 1,195-character prompt quoting five lines of the previous answer, author's bank), the gate weight fell from 30.5 to 5.6 (threshold 10): about 15,000 characters of unrelated recall became the one-line reminder. Telemetry records `quoted_lines`.

- **`import-transcript` continues sessions already logged by `auto-recall --log`.** The hook logs prompts under the client's session id and the import used `conversation:<id>`, so a bank that had used `--log` got every user prompt twice under two session names when transcripts were imported (and `session_meta` pointed at the import's name). When the bank already has events under the session id, the import now uses that name and skips user prompts already stored there (same text, trimmed). Moving from `--log` to the Stop hook, or running both, no longer duplicates prompts.

- **Hook output is capped at 9,500 characters** (`recall.maxChars`, `auto-recall --max-chars`; 0 turns it off). Claude Code moves a hook's output to a file when it is longer than 10,000 characters and puts only a 2 KB preview into the conversation, so most of an 8,000-token first-prompt recall was never seen unless the model opened the file. Measured with a test `UserPromptSubmit` hook and `claude -p` (Haiku 5.5) asked to repeat a marker at the end of the output: 9,900 characters were seen, 10,100 were cut to the preview; the limit counts characters, not bytes (9,500 Hangul characters, about 28 KB, were seen), and JSON `additionalContext` has the same limit. When the assembled output is longer, the same search result is assembled again with the budgets (search, continuation block, later prompts) scaled down, instead of cutting the text, so the ledger keeps its structure. In the author's bank an 8,000-token Korean recall is about 15,000–16,000 characters, so the effective first-prompt budget in Claude Code is now about half of `recall.budget`. Other clients were not measured; where hook output is shown in full, `maxChars: 0` keeps the whole budget.

- **`import-transcript` stores only what is worth remembering.** A session is kept as "user prompt → {agent result | user reply}… → agent closing": what a person wrote, the agent's final answer right before it (a reply such as "go with 8k" means nothing without it), and Claude Code's compaction summary (role `note`). Tool-call lines, the agent's intermediate messages, and prompts that a tool sent in place of a person are no longer stored. Replayed on the author's real transcripts (76 sessions), stored text fell from 1,827k to 571k characters (31%); 373 of 433 user turns keep the final answer they reply to.
  - Human decisions that came back as tool results are now stored: the answer to an `AskUserQuestion` (after its question and options), plan approval (after the plan), and what the user wrote when rejecting a tool call. Codex `request_user_input` questions are stored as the agent turn before the reply.
  - Orca's automated prompts (chat title, branch name, restart, dispatched-worker brief, worker reports relayed to the coordinator) are machine prompts: not stored, and `auto-recall` skips them. On the same transcripts they were about 27% of the characters in user turns.
  - The placeholder reply `No response requested.` is not stored as an agent result.
  - Events already in a bank are unchanged (raw history is append-only). To drop old tool lines and intermediate messages, import again into a new bank.
- **Auto-recall query cleanup** ([#18](https://github.com/kimseungdae/agent-longterm-context/issues/18)). Three changes to what the hook searches with (the stored prompt is unchanged):
  - **Template lines are dropped.** When the leading words of a prompt line (numbers treated as equal, value slots of up to 2 words skipped) match lines in 3 or more earlier user prompts of the bank for at least 3 words, that prefix is removed from the query. Relay headers such as `[… ] ts=… thread=… ticket=…` and repeated hand-off paragraphs no longer pull in unrelated sessions. No format is hard-coded. Limitation: a sentence of 3+ words that the user typed 3+ times is also treated as a template.
  - **Korean stopwords**: demonstratives, connectives and request endings (해당, 그러면, 어떻게, 확인해봐, 진행해 …) are no longer search terms. In small Korean banks these counted as rare words, so a follow-up like "그러면 어떻게 해야 할까?" passed the later-prompt threshold.
  - **URLs keep only repository and path names** (scheme, host, code-host owner, route words such as `pull`/`issues` and pure numbers are dropped). Applies to `context_recall` as well.
- Measured on the author's real bank (133 user prompts in 10 sessions, replayed in time order, each attached unit judged needed/helpful/irrelevant by Sonnet 5.5): unit precision 20.6% → 26.0%, needed units 3 → 4, attached text 177 KB → 142 KB. The rules were designed while looking at this set and only 10–11 recall blocks were judged, so treat the gain as optimistic. LongMemEval S and M (470 answerable questions × 4k/8k/16k): evidence completeness and token counts are identical on all 2,820 rows. Worst case on a 30,000-prompt bank: 1.3 s for a 60-line all-template prompt.

### Added

- **Continuation block on the first prompt.** Auto-recall now starts the first prompt of a session with the end of the most recent human session of the same project: its last two user requests with the agent's final answer right before each, its last final answer, and the remaining-work sections of a compaction summary (`recall.continuation`, default on; `recall.continuationBudget`, default 1400 tokens, taken out of `recall.budget`). It is attached whatever the prompt says ("계속" included), because the first prompt seldom points at the previous work. The project is the git repository (worktrees of one repository are one project; `.git` is read directly, `git` is not run). Orca worker sessions and chat-title/branch-name prompts are not candidates. When another session of the project was active within 30 minutes of the chosen one, one line says so. `import-transcript` records each session's project, kind and last activity in a new `session_meta` table (schema version unchanged; older versions ignore it). For transcripts imported before this version, run the import command in AGENTS.md step 12 once more.
  - Why: replaying the author's real transcripts in time order (71 sessions, 34 started by a person, 15 projects; every first prompt answered from the banks as they were at that moment), the first prompt's search found the session that a new session actually continues (most shared edited files) in 0 of 9 sessions, and in 0 of 21 sessions mentioned a file the session went on to touch. The continuation block picked it in 8 of 9 and mentioned such a file in 9 of 21, using at most 1,400 tokens (p50 781) instead of up to 8,000 (p50 6,822). With one bank for all projects, 80–84% of the first-prompt units came from other projects; per-project banks remove that, and the continuation block works in either layout. Small samples: the 95% interval for 8 of 9 is 56–98%. Details: [bench/session-recall/README.md](bench/session-recall/README.md#5-continuation-block-replay-of-real-transcripts).
- **Keyword sets from the agent** ([#13](https://github.com/kimseungdae/agent-longterm-context/issues/13)): `context_recall` takes `queries` (up to 6 keyword sets: synonyms, broader terms, related names) and `skip_sessions` (sessions already seen). The query and each set are searched separately and the rankings are fused with RRF; skipped sessions give their place to the next candidates. CLI: `alc recall <query> --also <set> --skip <session>`. Lexical search cannot find evidence worded differently, and expanding the query by rule did not help (pseudo-relevance feedback left evidence completeness unchanged, [#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)), so the words come from the agent that understands the question. Calls without the new arguments return the same text as before. Measured without an LLM on LongMemEval-S with the default 8k ledger: for the 28 of 470 answerable questions whose evidence did not fit, one more recall of the same question at 8k brought the missing evidence for none of them, and for 15 when the sessions already shown were skipped (evidence completeness 94.0% → 97.2%). After a 4k ledger the same second call recovered 31 of 67 (85.7% → 92.3%). Answer accuracy with this has not been measured yet.
- **Wrong-answer metrics in the benchmark** ([#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)): `run.mjs` records for every question whether the attached ledger showed every evidence turn (`auto_complete`) and, for a wrong answer to an answerable question, whether the model declined or committed to a wrong claim (`declined`, one more call to the judge model). `report.mjs` prints both, with accuracy split by evidence completeness and by tool use.
- **4k baseline on LongMemEval-S** ([#12](https://github.com/kimseungdae/agent-longterm-context/issues/12)), two runs with neutral session names, Haiku 5.5 reads, Sonnet 5.5 judges: **88.0% and 89.2%**, against 92.0 to 92.6% at 16k. The 4k ledger showed every evidence turn for 403 of 470 answerable questions; accuracy was 94.3% / 95.8% on those and 47.8% / 49.3% on the rest. 34 to 35 of the 51 to 58 wrong answers to answerable questions had evidence that did not fit. This is the measurement behind the 0.7.0 default of 8000. Ideas measured and not adopted are listed in [bench/longmemeval/README.md](bench/longmemeval/README.md#ideas-measured-and-not-adopted).

### Fixed

- **Orca worker sessions were taken for human sessions by the continuation block.** With [#23](https://github.com/kimseungdae/agent-longterm-context/pull/23) and [#24](https://github.com/kimseungdae/agent-longterm-context/pull/24) together, the import dropped the worker brief as a machine prompt before the session kind was decided from the first user text, so every worker and title/branch-name session became `main`. The kind is now decided from the first user text before machine prompts are dropped, skipping injected blocks (Codex sends `# AGENTS.md instructions` and `<environment_context>` as the first user messages). One rule table (`src/machine-prompts.mjs`) now decides both what is dropped and which session kind it marks. Re-import transcripts to correct `session_meta` rows written by the earlier code.
  - Replay on a second machine (the author's other PC; 235 Claude Code and Codex transcripts from 14 days, 153 human first prompts in 19 projects, same method as [bench/session-recall](bench/session-recall/README.md#5-continuation-block-replay-of-real-transcripts), no LLM): before the fix all 231 sessions were `main` and the block picked a worker session for 33 of 157 first prompts. After it: 156 main, 38 worker, 37 automation; the block alone picked the continued session in 18 of 32 sessions (6 of 22 before), and search plus block in 24 of 32 (search alone 19 of 32). On this machine search alone already found the continued session in more than half of the cases (0 of 9 on the first machine), and the block alone mentioned a file the session then touched in 10 of 59 (search: 27 of 59). Small samples, file mentions are a proxy.
- **Removed worktrees are grouped with their repository.** `projectKey()` reads `.git`, which no longer exists after a worktree folder is deleted, so transcripts imported later split one repository into one project per worktree (16 sessions into 13 keys in the replay above). When the folder is gone and no enclosing repository is found, a sibling git repository whose name plus `-` starts the folder name (`app-1234` → `app`; the longest such name wins) is used. Folders that still exist are unchanged.
- **The continuation block and the search share `recall.budget`** (review of #24). The block is capped at `min(continuationBudget, budget)`; the search gets what is left and is skipped when less than 100 tokens remain (it used to get at least 100 on top). A single line longer than the block's budget is shortened to fit.
- **Turns shown in the continuation block are not repeated in the search ledger** (review of #24). Session groups dropped them from their hits but still expanded them from `turns`.
- **`skip_sessions` refills from other sessions when skipped sessions fill the candidate cap** (review of #16). With `skip_sessions`, candidate queries (word index, Korean trigram/LIKE, passage indexes) exclude those sessions before the cap; the count of skipped sessions is taken separately. Calls without `skip_sessions`, including the hook, run the same queries as before.
- **Only Orca's exact branch-name prompt is a machine prompt** (review of #23). The prefix `Generate a short git branch name` also matched a person asking for one; the rule now matches Orca's two-line prompt ("…that summarizes the coding task|code changes described below." followed by "Output ONLY the branch name on a single line, nothing else.").
- Three `alc migrate` tests that create symbolic links are skipped when the OS refuses (`EPERM`: Windows without Developer Mode) instead of failing. Where links can be made they still run.

## [0.7.0] — 2026-12-08

Merges the fork's 0.3.0–0.6.2 work into this repository ([#17](https://github.com/kimseungdae/agent-longterm-context/pull/17), by @cskwork). The entries for 0.3.0–0.6.2 below come from that fork.

### Changed

- **Default first-prompt budget 4000 → 8000** (`auto-recall --budget`, `recall.budget`). Swept 4k–32k without an LLM on the 470 answerable LongMemEval questions: evidence fully shown rises 85.7% → 94.0% (S) and 70.2% → 83.4% (M) from 4k to 8k, then about 4 times more slowly per token (12k: 96.8% / 86.6%, 16k: 98.1% / 88.3%, M 32k: 93.4%). At 4k, answer accuracy was 88.0% and 89.2% (two runs, Haiku 5.5) against 92.0–92.6% at 16k. Because recall is attached in full only on the first prompt of a session (`firstPromptOnly`), the larger default costs once per session. Hooks that pass `--budget 4000` keep 4000. Answer accuracy at 8k has not been measured.
- Hook and config examples (README, docs/clients.md, examples/, AGENTS.md) use 8000.

### Fixed

- Tests pass on Windows. Temporary homes were deleted before the stores opened in them were closed (`t.after` runs in registration order and Windows cannot delete an open file); they are now removed when the test file exits. The unreadable-folder migrate test is skipped on Windows, where `chmod 000` does not block reads.

### Removed

- A compiled Python cache file under `bench/migrated-history/`; `__pycache__/` is ignored.

### Added

- **Recall diagnostics** ([#11](https://github.com/kimseungdae/agent-longterm-context/pull/11)): `context_recall` returns `data.diagnostics` (seed hits, sessions shown and omitted, truncated turns, tokens used, budget). The text the model sees is unchanged.
- **Paired retrieval comparison**: `retrieval.mjs --out` writes one line per question (evidence complete, latest-answer-session complete, tokens, recall time), and [retrieval-compare.mjs](bench/longmemeval/retrieval-compare.mjs) compares two such files with an exact McNemar test per budget and question type.
- **Session ID anonymization runs** in `bench/longmemeval/` (Codex paired evaluation, 500 questions) with a common-error analysis: [docs/accuracy-review.ko.md](docs/accuracy-review.ko.md), [docs/codex-common-errors.ko.md](docs/codex-common-errors.ko.md).

## [0.6.2] — 2026-12-08

### Changed

- **The later-prompt reminder makes the model search.** The old wording ("for earlier decisions, reasons, or work… call context_recall") let models answer from the first-prompt ledger; they searched in 23 of 197 LoCoMo reminder turns. The new one says memory was searched only for the first prompt, to search before answering when the answer is not in the conversation, and to search again with related words and in the other language (Korean/English) for lists. On the same 300 LoCoMo questions: 78.7% (0.6.1: 75.7%; every-prompt 79.7%, p = 0.74; Hindsight 66.7%, p = 0.0008), multi-hop 49.0% (was 39.2%), self-search 49 of 197, median later-turn input tokens 45,026 (was 43,861). [bench/session-recall/README.md](bench/session-recall/README.md#4-final-comparison-no-memory-vs-hindsight-vs-alc-multi-turn)

### Added

- `bench/locomo/evidence_recall.mjs`: no-LLM check of how many evidence turns a recall would attach, per LoCoMo category. It showed that multi-hop misses come from retrieval (30.7% of evidence turns never reach the candidates), not from the budget (1.8%).

## [0.6.1] — 2026-12-08

Final controlled comparison and recommendation: [bench/session-recall/README.md](bench/session-recall/README.md#recommendation). No change to defaults.

### Added

- **LoCoMo final run: no memory vs Hindsight vs ALC**, 30 multi-turn sessions × 10 questions, the same 300 questions per condition, one neutral system prompt, Haiku 5.5 + Sonnet 5.5 judge, paired McNemar with Holm correction. No memory 0.0%, Hindsight (its default reflect hook + recall tool) 66.7%, ALC every-prompt 79.7%, ALC 0.5.0 71.7%, ALC 0.6.0 75.7%. ALC 0.6.0 beats Hindsight (p = 0.014) and is not significantly below every-prompt recall (p = 0.24) with about 45% fewer input tokens on later turns. Hindsight leads on multi-hop questions (60.8% vs 39.2–49.0%).
- **`bench/locomo/`**: `none` and `hindsight` conditions, `hindsight_ingest.mjs` (store LoCoMo through Hindsight's retain), `hindsight_mcp.mjs` (Hindsight recall as a tool), `report.py` (session-bootstrap CIs, paired McNemar, Holm). The runner's system prompt no longer names any memory system.

## [0.6.0] — 2026-12-08

Later-prompt recall at 8000, and every evaluation in one place: [bench/session-recall/README.md](bench/session-recall/README.md).

### Changed

- **`recall.laterBudget` default 2000 → 8000.** When the gate attaches context on a later prompt, 8k matches every-prompt recall: LongMemEval-S 92.0% vs 93.8% on the 389 gated questions (2k: 74.8%), and multi-turn LoCoMo 92.0% vs 92.0% (2k: 80.9% vs 86.8%). On real sessions it still attaches about 72% less than every-prompt recall (14.8M vs 51.9M characters in 14 days). Set `recall.laterBudget: 2000` for the 0.5.0 behaviour.

### Added

- **`bench/session-recall/README.md`**: all evaluations of session-aware auto-recall (real sessions, LongMemEval single turn, LoCoMo multi-turn), with known limits. The weak spot is the reminder-only path: inside a conversation the model seldom searches by itself.
- **`bench/locomo/`**: a LoCoMo runner for multi-turn sessions (`--session-id` / `--resume`, the real `alc auto-recall --session` before each question) and its 600-row run.
- **LongMemEval `--mode later --later-budget 8000`** run: 85.8%.
- **LongMemEval `--mode later`** and its S-500 run: the question as a later prompt of a session with 0.5.0 defaults (2k ledger when weight ≥ 10, else the reminder). Haiku 5.5: **74.0%**, against 92.6% for a 16k ledger on every prompt (same sample, rules and judge). A control run with a 2k ledger on every question scores 74.4% (p = 0.90 against `later`), so the drop comes from the 2k budget, not from the weight gate or the reminder. Raise `recall.laterBudget` to trade context for accuracy on those prompts. [bench/longmemeval/README.md](bench/longmemeval/README.md#later-prompts-in-a-session---mode-later-050)

## [0.5.0] — 2026-12-08

Global setup, moving off Hindsight, and session-aware auto-recall. Details and numbers: [docs/migration-from-hindsight.md](docs/migration-from-hindsight.md).

### Changed

- **Auto-recall is session-aware.** The first prompt of a session gets the full recall (budget as before). Later prompts search again, drop past context that is already in this conversation or was already attached, and attach the rest only when it matches strongly (`recall.laterMinWeight`, default 10) at a small budget (`recall.laterBudget`, default 2000). Otherwise they get a one-line `<memory reminder>` to use `context_recall` / `context_read`. The marker file `<ALC_HOME>/recalled/<bank>/<sha1(session)>` lists the attached event ids. Calls without a session name (the benchmarks) still recall in full every time. To recall in full on every prompt, set `recall.firstPromptOnly: false` or pass `--every-prompt`.
- Why: replaying 28 real sessions (2,376 later prompts), full recall on every prompt would add a median 25,283 characters to 97.6% of them; a Sonnet judge rated that extra context needed for 1 of 120 random later prompts and irrelevant for 93. Strong matches only (weight ≥ 10) were needed for 6 of 120 and helpful for 57, and every judged needed case was above the threshold. At budget 2000 the 14-day total drops from 51.9M to 3.2M characters, and the key facts mostly stay.

### Added

- **`recall.laterMinWeight`, `recall.laterBudget`** (config, defaults 10 and 2000) and `auto-recall --later-min-weight` / `--later-budget` (0 = no search on later prompts).
- **`recall.reminder`** (config, default `true`) and `auto-recall --no-reminder`: the one-line reminder on later prompts with nothing to attach.
- **Bench `bench/migrated-history/session_recall_extract.mjs` + `judge_session_recall.py`**: replay real sessions, measure what later prompts would add (fresh-only weight, separate later budget), judged per prompt.
- **`recall.firstPromptOnly`** (config, default `true`) and `auto-recall --first-prompt-only` / `--every-prompt` / `--session`. Recall is attached once per session, then skipped. On 2,447 real prompts, 98.6% matched something, and per-prompt recall at budget 4000 piled up 844k characters in the top 10% of sessions; first-prompt-only keeps it at about 13k per session.
- **Global setup is the default** in [AGENTS.md](AGENTS.md): home folder mapped to one bank, user-scope MCP, user-level Claude Code and Codex hooks. Project-only setup is the alternative.
- **`integrations/hermes/alc`**: a Hermes memory provider (prefetch recall, turn logging, `alc_recall`/`alc_read`/`alc_remember`/`alc_state` tools).
- **`integrations/pi/alc-memory.ts`**: a Pi extension (recall as a hidden message before a run, turn logging after it).
- **`tools/migrate-hindsight/`**: export every Hindsight bank and import it into one ALC bank, preferring raw Claude Code / Codex transcripts when they still exist. Idempotent.
- **Bench `bench/migrated-history/`**: 40 new questions from the migrated history. Hindsight recall 67.5% (4k and 8k tokens) vs ALC focus 77.5% (4000) and 85.0% (8000), not significant (p=0.45, 0.09).

## [0.4.0] — 2026-12-07

Bring existing memory into ALC with one command.

### Added

- **`alc migrate <claude-memory|hindsight|transcripts|all>`**. It shows a plan by default and writes only with `--apply`. Reruns add nothing: each ADD/UPDATE records its source key and hash in the op's `detail.origin` (not in `reason`), so an edited source becomes an `UPDATE`, and an item the user rejected, replaced, or confirmed afterwards is left alone. A source already migrated into another bank stays there and is updated there; if another bank cannot be read, nothing is written. A failing bank is reported and the rest still run. Items added by hand earlier with `reason: "migrated from <key>"` are recognized too.
  - `claude-memory`: Claude Code memory files become state items. `feedback`/`user` are confirmed, `project`/`reference` are inferred. The bank comes from the project's work folder (`cwd` in its transcripts). When the transcripts are gone, the project folder name is matched against mapped folders (exact name or name + `-`, longest wins).
  - `hindsight`: Hindsight core pages (not `knowledge:feature-work`) become inferred `fact` items, read from a running server or `--hindsight-file`. Feature-work pages are skipped: as auto-injected context they scored 15.9% against 11.6% with no memory on 69 real coding questions. The full export is saved under `<ALC_HOME>/migrate/`. `--map` routes a Hindsight bank or a tag (for example `project:WEB=web`) to a bank.
  - `transcripts`: Claude Code and Codex transcripts through the existing idempotent import. Only sessions a person opened are imported (Claude Code other than SDK runs with entrypoint `sdk-*`; Codex other than `codex exec`, subagents, or Codex launched by Claude Code); `--include-automated` adds the rest. On one machine 3,364 of 3,675 transcripts were automated runs.
- `Store.origins()` lists migrated items. `config.bankFor()` is now the one bank rule for hooks and migrate (`--bank` > `ALC_BANK` > folder mapping > `default`).

## [0.3.0] — 2026-12-07

Coding-agent memory. This release (from the cskwork fork) adds what a coding agent needs to remember its own work: the agent's replies, not just the user's prompts. It also adds a ledger tuned for coding transcripts.

### Results on real coding sessions

The test set has 69 questions about real coding-agent sessions (135k events, 75% of them tool lines). Haiku 5.5 answered each question twice, and a Sonnet 5.5 judge graded the answers without knowing which condition produced them. Details are in [docs/coding-agent-tuning.md](docs/coding-agent-tuning.md).

| Condition | Accuracy, run 1 / run 2 | Recall CPU per turn |
|---|---|---|
| Hindsight recall, 4k | 44.9 / 44.9% | 6.4 s |
| 0.2.0 defaults, 4k | 37.7 / 34.8% | ~1 s |
| 0.2.0 defaults, 8k | 47.8 / 50.7% | ~1 s |
| **8k + passage index + `focus` ledger** | **62.3 / 63.8%** | ~0.3 s |

`focus` beats Hindsight 4k in both runs (exact McNemar p = 0.008, 0.011). These numbers are optimistic, because the settings were chosen on the same 69 questions.

The pre-registered check on LongMemEval-S found no difference: 500 questions, 16k, two runs, with `session` vs `focus` at 90.6 vs 89.2% (p = 0.28) and 90.4 vs 90.0% (p = 0.87). So `focus` is opt-in for coding histories, and `session` stays the default. See [bench/longmemeval/README.md](bench/longmemeval/README.md#ledger-focus-on-longmemeval-pre-registered-2026-12-07).

### Added

- **`alc import-transcript`** (a Stop hook). It reads new lines from Claude Code and Codex JSONL transcripts and stores user messages, agent replies, and one-line tool summaries. It is idempotent and keeps a cursor per bank. A file rewritten at the same path is read again from the start.
- **Folder-to-bank mapping** in `<ALC_HOME>/config.json` (`banks`). Worktrees and subfolders use the same bank, and hooks do nothing in folders that are not mapped.
- **Passage index (schema 3)** and **`recall.ledger = "focus"`**:
  - Non-tool events are split into passages of about 1,100 characters. Repeated passages are indexed once, keeping the newest.
  - Search combines Hangul bigrams and English words with BM25 and true document frequency.
  - The ledger shows the matched excerpts, the agent's reply after a matched user turn, and each excerpt only once.
  - Older banks migrate on open. Code before 0.3.0 cannot open a schema 3 bank.
- **`recall.ledger = "hits"`** and **`recall.excludeRoles`**.
- **`auto-recall --hook-json`** for the Codex UserPromptSubmit hook.
- **Telemetry** in `<ALC_HOME>/logs/*.jsonl`: time, CPU time and output size for each recall and each import.
- **Bench:** `--ledger` for `swap.mjs` and `retrieval.mjs`.

### Fixed

- **Hook timeout on long prompts.** A long pasted prompt took 141 s to recall, past the 15 s hook limit. It now takes 2.7 s, because search terms are capped at 32 and candidates are collected by id only.
- **Codex transcripts.**
  - Only `response_item` records are read, so boundaries are no longer duplicated.
  - User messages that appear only in the completion event are kept, and so are question titles from the question tool.
- **Claude Code transcripts.** User messages sent while the agent was working (`queued_command`) are imported. Compaction summaries are skipped.
- **Leak through `until`.** Recall no longer shows events after `until`.
- Task notifications are skipped when logging and recalling auto-recall prompts. Notifications already stored are excluded from recall output, and raw history is not deleted.

### Changed

- **Assistant replies in the ledger.**
  - The highest-ranked non-user hit is shown in full (up to 12,000 characters) when it ranks in the top 3.
  - An assistant reply no longer than 1.5 times its excerpt window is shown whole instead of cut.
  - On LongMemEval-S, single-session-assistant rose from 92.9% to 98.2%. Overall accuracy went from 88.2% to 89.2%, within noise (p = 0.42).

### Not enabled

`minWeight` (a relevance gate) and `recency` are available as options but off by default. Neither showed a significant gain.


### Same-reader comparison (bench)

- **Same-reader comparison with other memory systems.** [bench/longmemeval/swap.mjs](bench/longmemeval/swap.mjs) answers with a fixed model, AMB's prompt, and the official judge, changing only the memory: this repository's ledger, or the context another system retrieved in its published [Agent Memory Benchmark](https://github.com/vectorize-io/agent-memory-benchmark) run. [swap-report.mjs](bench/longmemeval/swap-report.mjs) adds a paired McNemar test.

| LongMemEval-S, 500 questions, Haiku 5.5 reads, Sonnet 5.5 judges | Accuracy | Mean context |
|---|---|---|
| agent-longterm-context (16k ledger, current code) | 89.2% | 12.7k tokens |
| agent-longterm-context (16k ledger, 0.2.0) | 88.2% | 12.6k tokens |
| Hindsight (AMB context) | 90.6% | 46.4k tokens |
| hybrid-search (AMB context) | 74.6% | 26.0k tokens |

The gap to Hindsight is not significant (McNemar p = 0.35; 0.12 with 0.2.0); the gap to hybrid-search is (p = 3.2 × 10⁻¹¹).

## [0.2.0] — 2026-12-07

The release that makes recall work. On LongMemEval-S, Claude Haiku 5.5 went from 68.0% (v0.1, 50 questions) to **92.6% on all 500 questions**, at $0.0065 per question and with no LLM call while storing.

### Benchmark results

| LongMemEval | Configuration | Accuracy | Answer cost per question |
|---|---|---|---|
| S, all 500 questions | Haiku 5.5, 16k-token ledger, answer rules | **92.6%** (95% CI 90.0–94.6) | **$0.0065** |
| S, 50-question sample | Sonnet 5.5, same | 94.0% | $0.086 |
| S, same 50 | Sonnet 5.5, whole history in the prompt | 94.0% | $0.744 |
| S, same 50 | Haiku 5.5, whole history in the prompt | 92.0% | $0.254 |
| M, 100-question sample (~1.5M tokens of history per question) | Haiku 5.5, 32k-token ledger | 87.0% | $0.0139 |
| Oracle (answer sessions only), 500 | Haiku 5.5, answer rules: the reading ceiling | 94.8% | $0.0028 |

Judge: Claude Sonnet 5.5 with the official LongMemEval prompts. How each step contributed (Haiku, all 500): ranked search + auto-recall 84.2% → user ledger 90.0% → answer rules 92.6%. Caveats are listed in the [README](README.md#limits-and-caveats).

### Added

- **Ranked search.** Raw events are ranked by fusing SQLite FTS5 BM25 over a Porter-stemmed word index with a rarity-weighted word-coverage score (RRF). The question itself can be the query. On S, answer sessions now rank in the top 10 for 90.9% of the questions (v0.1: 31.9%).
- **User ledger.** `context_recall` returns raw history grouped by session in date order: every user message of a matched session in full, the assistant's replies only where they matched, the weekday and "N days ago" on each session, and a closing line listing whatever did not fit the budget. Cut messages are marked with their full length.
- **`context_read` tool** (the 8th tool): full text of chosen events plus the neighbouring turns of the same session.
- **`alc auto-recall`** for a Claude Code `UserPromptSubmit` hook: searches with the user's message before the model sees it, attaches the ledger, and with `--log` stores the message with the hook's `session_id`.
- **Answer rules** in the Claude Code skill (`skills/agent-longterm-context/SKILL.md`): six rules for answering from memory (one definite answer, "never mentioned" is unknown and not zero, list then count, relative dates are relative to the session date, latest session wins).
- **`ALC_TZ`**: dates and times are shown in the display time zone (default: the system zone). Storage stays UTC.
- **`ALC_AUTO_RECALL=off`**: lets automation that shares the same Claude settings opt out, so machine prompts are neither stored nor given past context.
- **Benchmark kit** in `bench/longmemeval/`: `run.mjs` (modes `auto`, `alc`, `full`; `--guide`, `--effort`), `retrieval.mjs` (free, LLM-less metrics: session recall and evidence completeness at a token budget), `report.mjs` (with 95% confidence intervals), `chart.mjs`. Data files are streamed, so the 2.7 GB M set runs on an ordinary machine.

### Changed

- `context_recall` shows raw events as the ledger instead of 140-character snippets. With snippets, 45 of 74 wrong answers had an evidence message that was never displayed.
- The query no longer has a 12-term limit for raw-event ranking.
- README rewritten in English with measured results; the Korean README is `README.ko.md`.

### Upgrade notes

- **The database schema moves from 1 to 2 automatically** the first time a bank is opened (adds the word index and the session index, and indexes existing events). Nothing is deleted.
- To get the measured configuration in Claude Code, add the `UserPromptSubmit` hook from [docs/clients.md](docs/clients.md) and copy the skill.
- Tool output labels are still Korean (for example `10일 전`, "10 days ago"). The benchmark ran with these labels.

## [0.1.0] — 2026-12-04

First public version.

- SQLite store with append-only raw events, versioned state items, an operation log, relations, branches, and probes.
- Seven atomic state operations: `ADD`, `UPDATE`, `CONFIRM`, `REJECT`, `LINK`, `BRANCH`, `MERGE`.
- Confirmed vs inferred certainty on every item, shown in separate sections.
- Past state (`STATE at`) and difference between two times (`DIFF`).
- Lexical search in English and Korean (trigram index, Korean particle stripping).
- MCP stdio server with no SDK, CLI, install doctor. Zero npm dependencies.
- First LongMemEval-S pilot: 84.0% with Sonnet 5.5 and 68.0% with Haiku 5.5 on 50 questions, the agent searching by itself.

[0.2.0]: https://github.com/kimseungdae/agent-longterm-context/releases/tag/v0.2.0
[0.1.0]: https://github.com/kimseungdae/agent-longterm-context/tree/4ba2109
